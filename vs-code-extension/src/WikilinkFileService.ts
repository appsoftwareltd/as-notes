import * as vscode from 'vscode';
import * as path from 'path';
import type { IndexService, PageRow } from './IndexService.js';
import { getPathDistance } from './PathUtils.js';
import { toNotesRelativePath } from './NotesRootService.js';
import { getActiveLogger } from './LogService.js';

/**
 * Handles file resolution, existence checking, and creation for wikilink targets.
 *
 * When an IndexService is available (full mode), link resolution uses the persistent
 * index for global filename matching and alias resolution, with same-directory
 * preference and closest-folder tiebreak for disambiguation.
 *
 * Without an index (should not happen in normal operation), falls back to resolving
 * targets in the same directory as the source file.
 *
 * File resolution is case-insensitive throughout.
 */
export class WikilinkFileService {

    private indexService?: IndexService;
    private readonly notesRootUri?: vscode.Uri;

    constructor(indexService?: IndexService, notesRootUri?: vscode.Uri) {
        this.indexService = indexService;
        this.notesRootUri = notesRootUri;
    }

    /**
     * Set the index service (e.g. after initialisation).
     */
    setIndexService(indexService: IndexService): void {
        this.indexService = indexService;
    }

    /**
     * Build the URI for a wikilink target file (exact-case).
     *
     * @param sourceUri - URI of the document containing the wikilink
     * @param pageFileName - Sanitised page filename (without extension)
     * @returns URI pointing to `{sourceDir}/{pageFileName}.md`
     */
    resolveTargetUri(sourceUri: vscode.Uri, pageFileName: string): vscode.Uri {
        const sourceDir = path.dirname(sourceUri.fsPath);
        const targetPath = path.join(sourceDir, `${pageFileName}.md`);
        return vscode.Uri.file(targetPath);
    }

    /**
     * Build the URI for a **new** wikilink target file, respecting the
     * `notesFolder` and `createNotesInCurrentDirectory` settings.
     *
     * - If `createNotesInCurrentDirectory` is true AND the source file is
     *   NOT inside the journal folder: uses the source file's directory.
     * - Otherwise: uses the configured `notesFolder` (relative to workspace root).
     *
     * @param sourceUri - URI of the document containing the wikilink
     * @param pageFileName - Sanitised page filename (without extension)
     * @returns URI pointing to `{targetDir}/{pageFileName}.md`
     */
    resolveNewFileTargetUri(sourceUri: vscode.Uri, pageFileName: string): vscode.Uri {
        const rootUri = this.notesRootUri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
        if (!rootUri) {
            // No workspace -- fall back to source directory
            return this.resolveTargetUri(sourceUri, pageFileName);
        }

        const config = vscode.workspace.getConfiguration('as-notes');
        const createInCurrentDir = config.get<boolean>('createNotesInCurrentDirectory', false);

        if (createInCurrentDir && !this.isInsideJournalFolder(sourceUri, rootUri)) {
            return this.resolveTargetUri(sourceUri, pageFileName);
        }

        const notesFolder = config.get<string>('notesFolder', 'notes');
        const normalised = notesFolder.trim().replace(/^[/\\]+|[/\\]+$/g, '');
        const targetDir = normalised
            ? path.join(rootUri.fsPath, normalised)
            : rootUri.fsPath;
        const targetPath = path.join(targetDir, `${pageFileName}.md`);
        return vscode.Uri.file(targetPath);
    }

    /**
     * Check whether a source URI is inside the configured journal folder.
     */
    private isInsideJournalFolder(sourceUri: vscode.Uri, workspaceRoot: vscode.Uri): boolean {
        const config = vscode.workspace.getConfiguration('as-notes');
        const journalFolder = config.get<string>('journalFolder', 'journals');
        const normalised = journalFolder.trim().replace(/^[/\\]+|[/\\]+$/g, '');
        if (!normalised) {
            return false;
        }
        const journalDir = path.join(workspaceRoot.fsPath, normalised).replace(/\\/g, '/').toLowerCase();
        const sourceDir = path.dirname(sourceUri.fsPath).replace(/\\/g, '/').toLowerCase();
        return sourceDir === journalDir || sourceDir.startsWith(journalDir + '/');
    }

    /**
     * Resolve a wikilink target using the persistent index for global resolution.
     *
     * Resolution order:
     * 1. Direct filename match in the index (case-insensitive)
     *    - Single match → return it
     *    - Multiple matches → same-directory preference, then closest-folder tiebreak
     * 2. Alias match → return the canonical page
     * 3. No match → fall through (caller decides whether to auto-create)
     *
     * @param sourceUri - URI of the source document containing the link
     * @param pageFileName - Sanitised page filename without extension (e.g. "My Page")
     * @returns Resolution result with the target page info, or undefined if no match
     */
    resolveViaIndex(
        sourceUri: vscode.Uri,
        pageFileName: string,
    ): { page: PageRow; viaAlias: boolean } | undefined {
        if (!this.indexService?.isOpen) {
            return undefined;
        }

        const targetFilename = `${pageFileName}.md`;

        // Step 1: Direct filename match
        const directMatches = this.indexService.findPagesByFilename(targetFilename);
        if (directMatches.length === 1) {
            return { page: directMatches[0], viaAlias: false };
        }
        if (directMatches.length > 1) {
            // Disambiguate: same-directory preference, then closest folder
            const sourcePath = this.notesRootUri
                ? toNotesRelativePath(this.notesRootUri.fsPath, sourceUri.fsPath)
                : vscode.workspace.asRelativePath(sourceUri, false);
            const best = this.pickClosest(sourcePath, directMatches);
            return { page: best, viaAlias: false };
        }

        // Step 2: Alias match
        const aliasPage = this.indexService.resolveAlias(pageFileName);
        if (aliasPage) {
            return { page: aliasPage, viaAlias: true };
        }

        return undefined;
    }

    /**
     * Resolve the URI for a wikilink target, using the index for global resolution
     * when available, falling back to case-insensitive directory scan.
     *
     * @param sourceUri - URI of the document containing the wikilink
     * @param pageFileName - Sanitised page filename (without extension)
     * @returns Object with the resolved URI and whether it was via alias
     */
    async resolveTargetUriCaseInsensitive(
        sourceUri: vscode.Uri,
        pageFileName: string,
    ): Promise<{ uri: vscode.Uri; viaAlias: boolean }> {
        // Try index-based resolution first
        const indexResult = this.resolveViaIndex(sourceUri, pageFileName);
        if (indexResult) {
            const rootUri = this.notesRootUri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
            if (rootUri) {
                const resolvedUri = vscode.Uri.joinPath(rootUri, indexResult.page.path);
                return { uri: resolvedUri, viaAlias: indexResult.viaAlias };
            }
        }

        // Fallback: same-directory resolution with case-insensitive scan
        const sourceDir = path.dirname(sourceUri.fsPath);
        const targetName = `${pageFileName}.md`;
        const exactUri = vscode.Uri.file(path.join(sourceDir, targetName));

        // Fast path: exact-case match
        if (await this.fileExists(exactUri)) {
            return { uri: exactUri, viaAlias: false };
        }

        // Slow path: case-insensitive directory scan
        try {
            const dirUri = vscode.Uri.file(sourceDir);
            const entries = await vscode.workspace.fs.readDirectory(dirUri);
            const targetNameLower = targetName.toLowerCase();

            for (const [name] of entries) {
                if (name.toLowerCase() === targetNameLower) {
                    return {
                        uri: vscode.Uri.file(path.join(sourceDir, name)),
                        viaAlias: false,
                    };
                }
            }
        } catch {
            // Directory read failed — fall through to exact-case URI
        }

        return { uri: exactUri, viaAlias: false };
    }

    /**
     * Navigate to a wikilink target file, creating it if it doesn't exist.
     * Uses index-aware resolution for global filename matching and alias support.
     *
     * The index is derived and can be behind the disk (an encrypted note is never in it, a
     * pulled or ignored file may not be yet), so "not resolved" does not mean "not there":
     * the path about to be created is looked at itself, and a file that exists is opened as
     * it is, never written over.
     *
     * @param targetUri - Exact-case URI of the target `.md` file (where a new file is created)
     * @param pageFileName - Display name for notifications
     * @param sourceUri - URI of the source document (for resolution context)
     */
    async navigateToFile(
        targetUri: vscode.Uri,
        pageFileName: string,
        sourceUri?: vscode.Uri,
    ): Promise<void> {
        let resolvedUri = targetUri;

        if (sourceUri) {
            const result = await this.resolveTargetUriCaseInsensitive(sourceUri, pageFileName);
            resolvedUri = result.uri;
        }

        if (!(await this.fileExists(resolvedUri))) {
            // No match found: open what is at the creation path, or create it there.
            const existing = await this.findInDirectory(targetUri);
            if (existing) {
                resolvedUri = existing;
            } else {
                if (!(await this.createEmptyFile(targetUri))) {
                    getActiveLogger().error('fileService', `could not create ${targetUri.fsPath}: the workspace edit was not applied`);
                    vscode.window.showErrorMessage(`AS Notes: ${pageFileName}.md could not be created.`);
                    return;
                }
                vscode.window.showInformationMessage(`Created ${pageFileName}.md`);
                resolvedUri = targetUri;
            }
        }

        const document = await vscode.workspace.openTextDocument(resolvedUri);
        await vscode.window.showTextDocument(document);
    }

    /**
     * The file at `uri`, or one in the same folder whose name differs only in case.
     */
    private async findInDirectory(uri: vscode.Uri): Promise<vscode.Uri | undefined> {
        if (await this.fileExists(uri)) {
            return uri;
        }
        const dir = path.dirname(uri.fsPath);
        const nameLower = path.basename(uri.fsPath).toLowerCase();
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
        } catch {
            // The folder is not there yet, so neither is the file.
            return undefined;
        }
        const match = entries.find(([name]) => name.toLowerCase() === nameLower);
        return match ? vscode.Uri.file(path.join(dir, match[0])) : undefined;
    }

    /**
     * Create an empty file, leaving a file that is already there as it is. The edit, not a
     * check made before it, decides: `ignoreIfExists` cannot replace a file that appeared
     * meanwhile. (`overwrite` is left unset on purpose: VS Code reads `ignoreIfExists` only then.)
     *
     * @returns false when VS Code did not apply the edit
     */
    private async createEmptyFile(uri: vscode.Uri): Promise<boolean> {
        const edit = new vscode.WorkspaceEdit();
        edit.createFile(uri, { ignoreIfExists: true });
        return vscode.workspace.applyEdit(edit);
    }

    /**
     * Check whether a file exists at the given URI.
     */
    async fileExists(uri: vscode.Uri): Promise<boolean> {
        try {
            await vscode.workspace.fs.stat(uri);
            return true;
        } catch {
            return false;
        }
    }

    // ── Path distance helpers ──────────────────────────────────────────

    /**
     * Pick the closest page to the source from a list of candidates.
     * Prefers same-directory, then smallest directory distance.
     */
    private pickClosest(sourcePath: string, candidates: PageRow[]): PageRow {
        const sourceDir = path.dirname(sourcePath).replace(/\\/g, '/');

        let best = candidates[0];
        let bestDistance = Infinity;

        for (const candidate of candidates) {
            const candidateDir = path.dirname(candidate.path).replace(/\\/g, '/');

            // Same directory is highest priority
            if (candidateDir === sourceDir) {
                return candidate;
            }

            const distance = getPathDistance(sourceDir, candidateDir);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = candidate;
            }
        }

        return best;
    }
}
