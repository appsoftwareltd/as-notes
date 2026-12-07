import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
    Uri: {
        file: vi.fn((fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` })),
    },
    Range: class {
        constructor(public startLine: number, public startChar: number, public endLine: number, public endChar: number) { }
    },
    WorkspaceEdit: class {
        replaces: { range: { startLine: number; startChar: number; endChar: number }; text: string }[] = [];
        replace(_uri: unknown, range: { startLine: number; startChar: number; endChar: number }, text: string) {
            this.replaces.push({ range, text });
        }
    },
    workspace: {
        findFiles: vi.fn().mockResolvedValue([]),
        openTextDocument: vi.fn(),
        applyEdit: vi.fn().mockResolvedValue(true),
        textDocuments: [],
        fs: {
            readFile: vi.fn(),
            writeFile: vi.fn().mockResolvedValue(undefined),
            delete: vi.fn().mockResolvedValue(undefined),
        },
    },
}));

import * as vscode from 'vscode';
import { WikilinkService } from 'as-notes-common';
import { mergePageInto, reindexWorkspaceUri, updateLinksInWorkspace } from '../WikilinkRefactorService.js';

/** One line of an open document after the edits VS Code was handed, applied from the right. */
function lineAfterEdits(text: string): string {
    const edit = vi.mocked(vscode.workspace.applyEdit).mock.calls[0][0] as unknown as {
        replaces: { range: { startChar: number; endChar: number }; text: string }[];
    };
    return [...edit.replaces]
        .sort((a, b) => b.range.startChar - a.range.startChar)
        .reduce((line, r) => line.slice(0, r.range.startChar) + r.text + line.slice(r.range.endChar), text);
}

function writtenText(): string {
    return Buffer.from(vi.mocked(vscode.workspace.fs.writeFile).mock.calls[0][1]).toString('utf-8');
}

const nestedRenames = [
    { oldPageName: 'Outer [[Inner page]] x', newPageName: 'Outer [[In]] x' },
    { oldPageName: 'Inner page', newPageName: 'In' },
];

describe('WikilinkRefactorService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(vscode.workspace.textDocuments).splice(0, vi.mocked(vscode.workspace.textDocuments).length);
    });

    it('uses provided candidate URIs instead of scanning the whole workspace', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('[[OldName]]'),
        );

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        );

        expect(vscode.workspace.findFiles).not.toHaveBeenCalled();
        expect(vscode.workspace.fs.readFile).toHaveBeenCalledWith(candidateUri);
    });

    it('does not auto-save dirty affected documents after applying rename edits', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        const save = vi.fn().mockResolvedValue(true);
        const dirtyDoc = {
            uri: candidateUri,
            getText: () => '[[OldName]]',
            lineCount: 1,
            lineAt: (i: number) => ({ text: '[[OldName]]' }),
            isDirty: true,
            save,
        };

        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, dirtyDoc as never);

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        );

        expect(save).not.toHaveBeenCalled();
    });

    it('reads from open document buffer instead of disk when file is already open', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        const openDoc = {
            uri: candidateUri,
            lineCount: 1,
            lineAt: () => ({ text: '[[OldName]]' }),
        };

        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, openDoc as never);

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        );

        // Should use the open document, not fs.readFile
        expect(vscode.workspace.fs.readFile).not.toHaveBeenCalled();
        expect(vscode.workspace.applyEdit).toHaveBeenCalled();
    });

    it('reads from disk via fs.readFile for files not already open', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('[[OldName]]'),
        );

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        );

        // Should NOT open a document model — reads raw bytes instead
        expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
        expect(vscode.workspace.fs.readFile).toHaveBeenCalledWith(candidateUri);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
        expect(vscode.workspace.fs.writeFile).toHaveBeenCalledWith(
            candidateUri,
            Buffer.from('[[NewName]]', 'utf-8'),
        );
    });

    it('uses workspace edits only for files that are already open', async () => {
        const openUri = { fsPath: '/notes/Open.md', toString: () => 'file:///notes/Open.md' };
        const closedUri = { fsPath: '/notes/Closed.md', toString: () => 'file:///notes/Closed.md' };
        const openDoc = {
            uri: openUri,
            lineCount: 1,
            lineAt: () => ({ text: '[[OldName]]' }),
        };

        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, openDoc as never);
        vi.mocked(vscode.workspace.fs.readFile).mockImplementation(async (uri) => {
            if ((uri as { toString(): string }).toString() === closedUri.toString()) {
                return new TextEncoder().encode('[[OldName]]');
            }
            throw new Error('unexpected uri');
        });

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [openUri as never, closedUri as never] },
        );

        expect(vscode.workspace.applyEdit).toHaveBeenCalledTimes(1);
        expect(vscode.workspace.fs.writeFile).toHaveBeenCalledTimes(1);
        expect(vscode.workspace.fs.writeFile).toHaveBeenCalledWith(
            closedUri,
            Buffer.from('[[NewName]]', 'utf-8'),
        );
    });

    it('renames a nested link in a closed file without touching the text around it', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('see [[Outer [[Inner page]] x]] tail text'),
        );

        await updateLinksInWorkspace(new WikilinkService(), nestedRenames, { candidateUris: [candidateUri as never] });

        expect(writtenText()).toBe('see [[Outer [[In]] x]] tail text');
    });

    it('renames a nested link in an open file with edits that do not overlap', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        const text = 'see [[Outer [[Inner page]] x]] tail text';
        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, { uri: candidateUri, lineCount: 1, lineAt: () => ({ text }) } as never);

        await updateLinksInWorkspace(new WikilinkService(), nestedRenames, { candidateUris: [candidateUri as never] });

        expect(lineAfterEdits(text)).toBe('see [[Outer [[In]] x]] tail text');
    });

    it('renames a nested link on its own inside a link that is not renamed', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('[[Other [[Inner page]] y]] and [[Inner page]]'),
        );

        await updateLinksInWorkspace(new WikilinkService(), nestedRenames, { candidateUris: [candidateUri as never] });

        expect(writtenText()).toBe('[[Other [[In]] y]] and [[In]]');
    });

    it('renames two links on a line when the first is the shorter', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        const text = 'a [[Pea]] b [[Garden plan]] c';
        const renames = [
            { oldPageName: 'Pea', newPageName: 'Sweet pea' },
            { oldPageName: 'Garden plan', newPageName: 'Plot' },
        ];
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(new TextEncoder().encode(text));

        await updateLinksInWorkspace(new WikilinkService(), renames, { candidateUris: [candidateUri as never] });
        expect(writtenText()).toBe('a [[Sweet pea]] b [[Plot]] c');

        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, { uri: candidateUri, lineCount: 1, lineAt: () => ({ text }) } as never);
        await updateLinksInWorkspace(new WikilinkService(), renames, { candidateUris: [candidateUri as never] });
        expect(lineAfterEdits(text)).toBe('a [[Sweet pea]] b [[Plot]] c');
    });

    it('renames a link that differs from the page name only in case', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('[[project]] and [[PROJECT]] and [[Projects]]'),
        );

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'Project', newPageName: 'Plan' }],
            { candidateUris: [candidateUri as never] },
        );

        expect(writtenText()).toBe('[[Plan]] and [[Plan]] and [[Projects]]');
    });

    it('keeps each line ending of a closed file as it was', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('one\r\n[[OldName]]\ntwo\r\n[[OldName]]\n'),
        );

        await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        );

        expect(writtenText()).toBe('one\r\n[[NewName]]\ntwo\r\n[[NewName]]\n');
    });

    it('searches no file when it is given none', async () => {
        const result = await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [] },
        );

        expect(result).toEqual([]);
        expect(vscode.workspace.findFiles).not.toHaveBeenCalled();
        expect(vscode.workspace.fs.readFile).not.toHaveBeenCalled();
    });

    it('fails when VS Code does not apply the edits to the open files', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, { uri: candidateUri, lineCount: 1, lineAt: () => ({ text: '[[OldName]]' }) } as never);
        vi.mocked(vscode.workspace.applyEdit).mockResolvedValueOnce(false);

        await expect(updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        )).rejects.toThrow('The links in the files that are open could not be updated.');
    });

    it('skips files that do not contain any old page name', async () => {
        const candidateUri = { fsPath: '/notes/Ref.md', toString: () => 'file:///notes/Ref.md' };
        vi.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            new TextEncoder().encode('No wikilinks here'),
        );

        const result = await updateLinksInWorkspace(
            new WikilinkService(),
            [{ oldPageName: 'OldName', newPageName: 'NewName' }],
            { candidateUris: [candidateUri as never] },
        );

        expect(result).toHaveLength(0);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    });
});

describe('reindexWorkspaceUri', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(vscode.workspace.textDocuments).splice(0, vi.mocked(vscode.workspace.textDocuments).length);
    });

    it('indexes an open file through the scanner, which may refuse it', async () => {
        const uri = { fsPath: '/notes/Secret.enc.md', toString: () => 'file:///notes/Secret.enc.md' };
        const doc = { uri, getText: () => 'decrypted text with [[OldName]]' };
        vi.mocked(vscode.workspace.textDocuments).splice(0, 0, doc as never);
        const indexScanner = { indexFile: vi.fn(), indexBuffer: vi.fn().mockReturnValue(false) };

        expect(await reindexWorkspaceUri(uri as never, { indexScanner })).toBe('skipped');

        expect(indexScanner.indexBuffer).toHaveBeenCalledWith(doc, expect.any(Number));
        expect(indexScanner.indexFile).not.toHaveBeenCalled();
    });

    it('indexes a closed file from disk', async () => {
        const uri = { fsPath: '/notes/Plan.md', toString: () => 'file:///notes/Plan.md' };
        const indexScanner = { indexFile: vi.fn().mockResolvedValue(undefined), indexBuffer: vi.fn() };

        expect(await reindexWorkspaceUri(uri as never, { indexScanner })).toBe('disk');

        expect(indexScanner.indexFile).toHaveBeenCalledWith(uri);
    });
});

describe('mergePageInto', () => {
    const sourceUri = { fsPath: '/notes/Old.md', toString: () => 'file:///notes/Old.md' };
    const targetUri = { fsPath: '/notes/New.md', toString: () => 'file:///notes/New.md' };
    let targetSave: ReturnType<typeof vi.fn>;
    let sourceSave: ReturnType<typeof vi.fn>;

    const doc = (text: string, save: ReturnType<typeof vi.fn>) => ({
        getText: () => text,
        lineCount: 1,
        lineAt: () => ({ range: { start: 0, end: text.length } }),
        save,
    });

    beforeEach(() => {
        vi.clearAllMocks();
        targetSave = vi.fn().mockResolvedValue(true);
        sourceSave = vi.fn().mockResolvedValue(true);
        vi.mocked(vscode.workspace.applyEdit).mockResolvedValue(true);
        vi.mocked(vscode.workspace.fs.delete).mockResolvedValue(undefined);
        vi.mocked(vscode.workspace.openTextDocument).mockImplementation((async (uri: unknown) =>
            (uri === sourceUri ? doc('old text', sourceSave) : doc('new text', targetSave))) as never);
    });

    it('applies the merged text, saves the target, then moves the source to the trash', async () => {
        await mergePageInto(sourceUri as never, targetUri as never);

        const edit = vi.mocked(vscode.workspace.applyEdit).mock.calls[0][0] as unknown as { replaces: { text: string }[] };
        expect(edit.replaces.map((r) => r.text)).toEqual(['new text\n\nold text']);
        expect(sourceSave).not.toHaveBeenCalled();
        expect(vscode.workspace.fs.delete).toHaveBeenCalledWith(sourceUri, { useTrash: true });
        const order = [
            vi.mocked(vscode.workspace.applyEdit).mock.invocationCallOrder[0],
            targetSave.mock.invocationCallOrder[0],
            vi.mocked(vscode.workspace.fs.delete).mock.invocationCallOrder[0],
        ];
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('keeps the source when the edit is refused', async () => {
        vi.mocked(vscode.workspace.applyEdit).mockResolvedValue(false);

        await expect(mergePageInto(sourceUri as never, targetUri as never)).rejects.toThrow(
            '"New.md" could not be changed, so nothing was merged. "Old.md" is as it was.',
        );

        expect(targetSave).not.toHaveBeenCalled();
        expect(vscode.workspace.fs.delete).not.toHaveBeenCalled();
    });

    it('keeps the source when the merged target is not saved', async () => {
        targetSave.mockResolvedValue(false);

        await expect(mergePageInto(sourceUri as never, targetUri as never)).rejects.toThrow(
            'The merged text of "New.md" could not be saved. It is in the editor, not saved, and "Old.md" is as it was.',
        );

        expect(vscode.workspace.fs.delete).not.toHaveBeenCalled();
    });

    it('says the source is still there when the trash refuses it', async () => {
        vi.mocked(vscode.workspace.fs.delete).mockRejectedValue(new Error('no trash here'));

        await expect(mergePageInto(sourceUri as never, targetUri as never)).rejects.toThrow(
            '"Old.md" was merged into "New.md" but could not be moved to the trash, so it is still there. Delete it yourself. (no trash here)',
        );
    });
});
