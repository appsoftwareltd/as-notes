import * as vscode from 'vscode';
import * as path from 'path';
import { FrontMatterService, WikilinkService } from 'as-notes-common';
import type { IndexScanner } from './IndexScanner.js';

export interface UpdateLinksInWorkspaceOptions {
    candidateUris?: vscode.Uri[];
}

export interface ReindexWorkspaceUriDeps {
    indexScanner: Pick<IndexScanner, 'indexFile' | 'indexBuffer'>;
}

/**
 * Replace every `[[oldPageName]]` wikilink with `[[newPageName]]` in the candidate files.
 *
 * - **Names match whatever their case**, as link resolution does: `[[project]]` is a link to
 *   `Project.md` and is renamed with it.
 * - **The outermost renamed link wins.** A link nested in a renamed link is part of that
 *   link's name, and the new name already says what it becomes. A link nested in a link that
 *   is not renamed is replaced on its own.
 * - **Nothing else changes**: every other character stays, and each line keeps its own ending.
 * - **Files that are open** are changed in one `WorkspaceEdit`, whose edits never overlap;
 *   **closed files** are rewritten on disk.
 *
 * Only `candidateUris` are looked at. The caller takes them from the index, so a file the index
 * may not hold (an encrypted note, an ignored file, a file outside the notes root) is never
 * read or rewritten here.
 *
 * @throws when VS Code does not apply the edit to the open files
 */
export async function updateLinksInWorkspace(
    wikilinkService: WikilinkService,
    renames: { oldPageName: string; newPageName: string }[],
    options?: UpdateLinksInWorkspaceOptions,
): Promise<vscode.Uri[]> {
    if (renames.length === 0) { return []; }

    const mdFiles = dedupeUris(options?.candidateUris ?? []);
    const workspaceEdit = new vscode.WorkspaceEdit();
    let hasOpenDocumentEdits = false;
    const affectedUris = new Map<string, vscode.Uri>();
    const renameMap = new Map(renames.map(rename => [rename.oldPageName.toLowerCase(), rename.newPageName]));

    // Old page names for a cheap pre-scan check.
    const oldPageNames = [...renameMap.keys()];

    for (const fileUri of mdFiles) {
        // Prefer already-open document buffers; for closed files, read raw
        // bytes from disk so we don't open a document model unnecessarily.
        const openDoc = vscode.workspace.textDocuments.find(
            d => d.uri.toString() === fileUri.toString(),
        );

        if (openDoc) {
            for (let line = 0; line < openDoc.lineCount; line++) {
                const text = openDoc.lineAt(line).text;
                if (!mentionsAny(text, oldPageNames)) { continue; }
                for (const replacement of planLinkReplacements(text, wikilinkService, renameMap)) {
                    const range = new vscode.Range(line, replacement.start, line, replacement.end);
                    workspaceEdit.replace(fileUri, range, replacement.text);
                    hasOpenDocumentEdits = true;
                    affectedUris.set(fileUri.toString(), fileUri);
                }
            }
            continue;
        }

        const raw = await vscode.workspace.fs.readFile(fileUri);
        const fullText = Buffer.from(raw).toString('utf-8');

        // Quick pre-scan: skip files whose content doesn't mention any old
        // page name (avoids the more expensive per-line wikilink extraction).
        if (!mentionsAny(fullText, oldPageNames)) {
            continue;
        }

        const updatedText = rewriteClosedDocument(fullText, wikilinkService, renameMap);
        if (updatedText !== fullText) {
            await vscode.workspace.fs.writeFile(fileUri, Buffer.from(updatedText, 'utf-8'));
            affectedUris.set(fileUri.toString(), fileUri);
        }
    }

    if (hasOpenDocumentEdits && !(await vscode.workspace.applyEdit(workspaceEdit))) {
        throw new Error('The links in the files that are open could not be updated.');
    }

    return [...affectedUris.values()];
}

/**
 * Index a file again after a refactor: from its editor when it is open, so text not yet saved
 * counts, else from disk. Both ways go through the scanner, which leaves out what the index
 * must not hold (an encrypted note, decrypted in its editor or not; an ignored file; a file
 * outside the notes root).
 *
 * @returns where the text came from, or 'skipped' for an open file the index must not hold
 */
export async function reindexWorkspaceUri(
    uri: vscode.Uri,
    { indexScanner }: ReindexWorkspaceUriDeps,
): Promise<'buffer' | 'disk' | 'skipped'> {
    const openDocument = vscode.workspace.textDocuments.find(
        doc => doc.uri.toString() === uri.toString(),
    );

    if (openDocument) {
        return indexScanner.indexBuffer(openDocument, Date.now()) ? 'buffer' : 'skipped';
    }

    await indexScanner.indexFile(uri);
    return 'disk';
}

/**
 * Merge the source page into the target page (front matter merged with the target's values
 * first, the source's body after the target's), then move the source file to the trash.
 *
 * The source goes only when its text is in the target's file on disk: the edit must be
 * applied and the target saved first. If either fails, or the trash refuses the file, the
 * source is left where it is and the error says which step failed. The trash, not a plain
 * delete, so that a merge made by mistake can be taken back.
 *
 * @throws with words for the person when a step fails
 */
export async function mergePageInto(sourceUri: vscode.Uri, targetUri: vscode.Uri): Promise<void> {
    const sourceName = path.basename(sourceUri.fsPath);
    const targetName = path.basename(targetUri.fsPath);
    const sourceDoc = await vscode.workspace.openTextDocument(sourceUri);
    const targetDoc = await vscode.workspace.openTextDocument(targetUri);

    const mergedContent = new FrontMatterService().mergeDocuments(
        targetDoc.getText(),
        sourceDoc.getText(),
    );

    const edit = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(
        targetDoc.lineAt(0).range.start,
        targetDoc.lineAt(targetDoc.lineCount - 1).range.end,
    );
    edit.replace(targetUri, fullRange, mergedContent);
    if (!(await vscode.workspace.applyEdit(edit))) {
        throw new Error(`"${targetName}" could not be changed, so nothing was merged. "${sourceName}" is as it was.`);
    }
    if (!(await targetDoc.save())) {
        throw new Error(`The merged text of "${targetName}" could not be saved. It is in the editor, not saved, and "${sourceName}" is as it was.`);
    }

    try {
        await vscode.workspace.fs.delete(sourceUri, { useTrash: true });
    } catch (err) {
        throw new Error(
            `"${sourceName}" was merged into "${targetName}" but could not be moved to the trash, so it is still there. Delete it yourself. (${err instanceof Error ? err.message : String(err)})`,
        );
    }
}

function dedupeUris(uris: vscode.Uri[]): vscode.Uri[] {
    const unique = new Map<string, vscode.Uri>();
    for (const uri of uris) {
        unique.set(uri.toString(), uri);
    }
    return [...unique.values()];
}

function mentionsAny(text: string, lowerCaseNames: string[]): boolean {
    const lower = text.toLowerCase();
    return lowerCaseNames.some(name => lower.includes(name));
}

/**
 * The text with its links renamed. The text is cut at its line endings, which are kept as
 * they are: a file with both `\n` and `\r\n` keeps both.
 */
function rewriteClosedDocument(
    originalText: string,
    wikilinkService: WikilinkService,
    renameMap: Map<string, string>,
): string {
    return originalText
        .split(/(\r?\n)/)
        .map((piece, index) => (index % 2 === 0 ? replaceLinksInLine(piece, wikilinkService, renameMap) : piece))
        .join('');
}

export interface LinkReplacement {
    /** First character of the link, `[`. */
    start: number;
    /** One past the link's last `]`. */
    end: number;
    /** The link with its new name. */
    text: string;
}

/**
 * The replacements that rename the links of one line, in the order they stand in the line.
 * No two overlap: a link inside a link that is itself replaced is left out.
 *
 * @param renameMap - new page name by old page name in lower case
 */
export function planLinkReplacements(
    text: string,
    wikilinkService: WikilinkService,
    renameMap: Map<string, string>,
): LinkReplacement[] {
    // Longest first, so a link is always met before the links inside it.
    const wikilinks = [...wikilinkService.extractWikilinks(text)].sort((a, b) => b.length - a.length);
    const replacements: LinkReplacement[] = [];

    for (const wikilink of wikilinks) {
        const newPageName = renameMap.get(wikilink.pageName.toLowerCase());
        if (!newPageName || newPageName === wikilink.pageName) {
            continue;
        }
        const start = wikilink.startPositionInText;
        const end = wikilink.endPositionInText + 1;
        if (replacements.some(outer => start >= outer.start && end <= outer.end)) {
            continue;
        }
        replacements.push({ start, end, text: `[[${newPageName}]]` });
    }

    return replacements.sort((a, b) => a.start - b.start);
}

function replaceLinksInLine(
    text: string,
    wikilinkService: WikilinkService,
    renameMap: Map<string, string>,
): string {
    let updated = '';
    let at = 0;
    for (const replacement of planLinkReplacements(text, wikilinkService, renameMap)) {
        updated += text.slice(at, replacement.start) + replacement.text;
        at = replacement.end;
    }
    return updated + text.slice(at);
}
