import * as vscode from 'vscode';
import * as path from 'path';
import { IndexService, type ScanSummary } from './IndexService.js';
import { IgnoreService } from './IgnoreService.js';
import { LogService, NO_OP_LOGGER, formatLogError } from './LogService.js';
import { isInsideNotesRoot, toNotesRelativePath } from './NotesRootService.js';

/**
 * Orchestrates filesystem scanning and delegates to IndexService for DB operations.
 * This is the VS Code-dependent layer; IndexService stays pure for testability.
 *
 * The `notesRoot` URI passed to the constructor determines the scanning scope.
 * All relative paths stored in the index are relative to this root.
 */
export class IndexScanner {

    private readonly logger: LogService;

    constructor(
        private readonly indexService: IndexService,
        private readonly notesRoot: vscode.Uri,
        private readonly ignoreService?: IgnoreService,
        logger?: LogService,
    ) {
        this.logger = logger ?? NO_OP_LOGGER;
    }

    /** Compute a path relative to the notes root. */
    private relativePath(uri: vscode.Uri): string {
        return toNotesRelativePath(this.notesRoot.fsPath, uri.fsPath);
    }

    /**
     * The order of the operations on each page: the number of the latest one begun on a path.
     * A disk read is two awaits long, and a file can be deleted, renamed away or indexed from
     * newer text while it runs. Only the operation begun last on a path may write its page, so
     * a read that was overtaken writes nothing: no deleted page comes back, and no older text
     * replaces newer. Modelled in spec/live-index (`ReadsVoided`, `SweepSkipsTouched`).
     */
    private clock = 0;
    private readonly latest = new Map<string, number>();

    /** Begin an operation on a path: it is now the latest one there. */
    private begin(relativePath: string): number {
        const tick = ++this.clock;
        this.latest.set(relativePath, tick);
        return tick;
    }

    /**
     * Index a single file by URI. Reads content, resolves mtime, and delegates
     * to IndexService.indexFileContent().
     *
     * `.enc.md` files are silently skipped -- they are never indexed.
     *
     * @returns false when nothing was indexed: a file the index must not hold, or a read that
     *          was overtaken while it ran (the file was removed, or indexed again since)
     */
    async indexFile(uri: vscode.Uri): Promise<boolean> {
        if (!this.isIndexable(uri)) { return false; }
        const relativePath = this.relativePath(uri);
        const filename = path.basename(uri.fsPath);
        const tick = this.begin(relativePath);

        const contentBytes = await vscode.workspace.fs.readFile(uri);
        const content = Buffer.from(contentBytes).toString('utf-8');

        const stat = await vscode.workspace.fs.stat(uri);
        const mtime = stat.mtime;

        if (this.latest.get(relativePath) !== tick) {
            this.logger.info('IndexScanner', `indexFile: ${relativePath} was removed or indexed again while it was read; this read is dropped`);
            return false;
        }
        this.indexService.indexFileContent(relativePath, filename, content, mtime);
        return true;
    }

    /**
     * Index an open document's text, saved or not. Returns false, and indexes nothing, for a
     * file the index must not hold (see `isIndexable`).
     */
    indexBuffer(document: { uri: vscode.Uri; getText(): string }, mtime: number): boolean {
        if (!this.isIndexable(document.uri)) { return false; }
        const relativePath = this.relativePath(document.uri);
        this.begin(relativePath);
        this.indexService.indexFileContent(relativePath, path.basename(document.uri.fsPath), document.getText(), mtime);
        return true;
    }

    /**
     * Take a file that was deleted or renamed away out of the index. A read of it still
     * running writes nothing afterwards.
     *
     * @param relativePath - the file's path from the notes root
     */
    forgetFile(relativePath: string): void {
        this.begin(relativePath);
        this.indexService.removePage(relativePath);
    }

    /**
     * Take every file under a folder that was deleted or renamed away out of the index, with
     * the reads of them still running.
     *
     * @param relativePath - the folder's path from the notes root
     */
    forgetFolder(relativePath: string): void {
        const under = `${relativePath}/`;
        for (const known of [...this.latest.keys()]) {
            if (known.startsWith(under)) { this.begin(known); }
        }
        for (const page of this.indexService.getAllPages()) {
            if (page.path.startsWith(under)) {
                this.begin(page.path);
                this.indexService.removePage(page.path);
            }
        }
    }

    /**
     * Whether the index may hold this file: inside the notes root, not encrypted (`.enc.md`,
     * whose text must never reach the index, decrypted or not) and not ignored.
     */
    isIndexable(uri: vscode.Uri): boolean {
        if (uri.fsPath.toLowerCase().endsWith('.enc.md')) { return false; }
        if (!isInsideNotesRoot(this.notesRoot.fsPath, uri.fsPath)) { return false; }
        return !this.ignoreService?.isIgnored(this.relativePath(uri));
    }

    /**
     * Full scan: walk the workspace for all markdown files, index each one,
     * and remove DB entries for files no longer on disk.
     *
     * Optionally reports progress via a VS Code progress callback.
     */
    async fullScan(
        progress?: vscode.Progress<{ message?: string; increment?: number }>,
        token?: vscode.CancellationToken,
    ): Promise<{ filesIndexed: number; linksFound: number }> {
        const pattern = new vscode.RelativePattern(this.notesRoot, '**/*.{md,markdown}');
        const allFiles = await vscode.workspace.findFiles(pattern);
        // Never index encrypted files -- their content is ciphertext, not markdown.
        // Also filter out any file matching an .asnotesignore pattern.
        const files = allFiles.filter(u => {
            if (u.fsPath.toLowerCase().endsWith('.enc.md')) { return false; }
            const rel = this.relativePath(u);
            if (this.ignoreService?.isIgnored(rel)) { return false; }
            return true;
        });

        this.logger.info('IndexScanner', `fullScan: starting — ${files.length} files (${allFiles.length} total, ${allFiles.length - files.length} filtered)`);
        const end = this.logger.time('IndexScanner', 'fullScan');

        // Get all paths currently in the DB
        const existingPages = this.indexService.getAllPages();
        const existingPaths = new Set(existingPages.map(p => p.path));
        const scannedPaths = new Set<string>();

        let filesIndexed = 0;
        const total = files.length;

        for (const fileUri of files) {
            if (token?.isCancellationRequested) { break; }

            const relativePath = this.relativePath(fileUri);
            scannedPaths.add(relativePath);

            try {
                await this.indexFile(fileUri);
                filesIndexed++;

                if (progress) {
                    const pct = Math.round((filesIndexed / total) * 100);
                    progress.report({
                        message: `Indexing ${filesIndexed}/${total} files (${pct}%)`,
                        increment: (1 / total) * 100,
                    });
                }

                // Log progress every 500 files
                if (filesIndexed % 500 === 0) {
                    this.logger.info('IndexScanner', `fullScan: progress ${filesIndexed}/${total} files`);
                }
            } catch (err) {
                this.logger.warn('IndexScanner', `failed to index ${relativePath}: ${formatLogError(err)}`);
            }
        }

        // Remove DB entries for files no longer on disk
        for (const existingPath of existingPaths) {
            if (!scannedPaths.has(existingPath)) {
                this.indexService.removePage(existingPath);
            }
        }

        // Count total links — single COUNT(*) query avoids 18k+ per-page
        // queries that would stress the WASM heap after a large scan.
        const linksFound = this.indexService.getTotalLinkCount();

        end();
        this.logger.info('IndexScanner', `fullScan: complete — ${filesIndexed} files indexed, ${linksFound} links found`);
        return { filesIndexed, linksFound };
    }

    /**
     * Stale scan: compare file mtimes against the index and re-index only
     * files that are new, modified, or deleted since last indexing.
     */
    async staleScan(
        progress?: vscode.Progress<{ message?: string; increment?: number }>,
        token?: vscode.CancellationToken,
    ): Promise<ScanSummary> {
        // Before the files are listed: what happens to a page from here on is newer than the list.
        const scanTick = ++this.clock;
        const pattern = new vscode.RelativePattern(this.notesRoot, '**/*.{md,markdown}');
        const allFiles = await vscode.workspace.findFiles(pattern);
        // Never index encrypted files -- their content is ciphertext, not markdown.
        // Also filter out any file matching an .asnotesignore pattern.
        const files = allFiles.filter(u => {
            if (u.fsPath.toLowerCase().endsWith('.enc.md')) { return false; }
            const rel = this.relativePath(u);
            if (this.ignoreService?.isIgnored(rel)) { return false; }
            return true;
        });

        const existingPages = this.indexService.getAllPages();
        const scannedPaths = new Set<string>();

        this.logger.info('IndexScanner', `staleScan: starting — ${files.length} files on disk, ${existingPages.length} in index`);
        const end = this.logger.time('IndexScanner', 'staleScan');

        const summary: ScanSummary = {
            newFiles: 0,
            staleFiles: 0,
            deletedFiles: 0,
            unchanged: 0,
        };

        const total = files.length;
        let processed = 0;

        for (const fileUri of files) {
            if (token?.isCancellationRequested) { break; }

            const relativePath = this.relativePath(fileUri);

            try {
                let stat: vscode.FileStat;
                try {
                    stat = await vscode.workspace.fs.stat(fileUri);
                } catch (err) {
                    // Deleted since it was listed: not on disk, so not scanned. Any other
                    // failure says nothing about the file, and its page stays.
                    if (!isFileNotFound(err)) { scannedPaths.add(relativePath); }
                    throw err;
                }
                scannedPaths.add(relativePath);
                // The page as it is now, not as it was when the scan began: a handler may
                // have indexed the file since.
                const existing = this.indexService.getPageByPath(relativePath);

                if (!existing) {
                    // New file — not in DB
                    await this.indexFile(fileUri);
                    summary.newFiles++;
                } else if (stat.mtime > existing.indexed_at) {
                    // Stale — file modified since last index
                    await this.indexFile(fileUri);
                    summary.staleFiles++;
                } else {
                    summary.unchanged++;
                }
            } catch (err) {
                this.logger.warn('IndexScanner', `failed to scan ${relativePath}: ${formatLogError(err)}`);
            }

            processed++;
            if (progress) {
                progress.report({
                    message: `Scanning ${processed}/${total} files`,
                    increment: (1 / total) * 100,
                });
            }
        }

        // Detect deleted files (in DB but not on disk). Only a page nothing has touched since
        // the scan began: the list of files is that old, so a page indexed or removed since
        // then (a file made while the scan ran) is newer than what the scan knows.
        if (!token?.isCancellationRequested) {
            for (const { path: existingPath } of existingPages) {
                if (!scannedPaths.has(existingPath) && (this.latest.get(existingPath) ?? 0) < scanTick) {
                    this.forgetFile(existingPath);
                    summary.deletedFiles++;
                }
            }
        }

        end();
        this.logger.info('IndexScanner', `staleScan: complete — ${summary.newFiles} new, ${summary.staleFiles} stale, ${summary.deletedFiles} deleted, ${summary.unchanged} unchanged`);
        return summary;
    }
}

/** Whether a file system error says the file is not there (VS Code's code, or Node's). */
function isFileNotFound(err: unknown): boolean {
    const code = (err as { code?: unknown } | null)?.code;
    return code === 'FileNotFound' || code === 'ENOENT';
}
