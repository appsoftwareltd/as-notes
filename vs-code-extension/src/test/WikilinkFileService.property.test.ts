import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Following a wikilink opens a note, and creates it only when there is none. Whatever the disk
 * holds and whatever the index knows of it (nothing, part of it, rows for files that are gone,
 * an alias), no file that exists has its bytes changed: the index is derived and may be behind
 * the disk, so a file it does not hold may still be there.
 *
 * Fixed seed and run count. `FILESERVICE_FUZZ_RUNS` and `FILESERVICE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.FILESERVICE_FUZZ_SEED;
    return { numRuns: Number(process.env.FILESERVICE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const ROOT = '/home/sample/vault';

/** A file system in memory, and what the editor was asked to do. */
const disk = vi.hoisted(() => ({
    files: new Map<string, string>(),
    opened: [] as string[],
    messages: [] as string[],
    config: {} as Record<string, unknown>,
    refuseEdits: false,
}));

vi.mock('vscode', () => {
    const uri = (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` });
    const stat = async (u: { fsPath: string }) => {
        if (!disk.files.has(u.fsPath)) { throw new Error('ENOENT'); }
        return { mtime: 1 };
    };
    class WorkspaceEdit {
        creates: { fsPath: string; options?: { overwrite?: boolean; ignoreIfExists?: boolean } }[] = [];
        createFile(u: { fsPath: string }, options?: { overwrite?: boolean; ignoreIfExists?: boolean }) {
            this.creates.push({ fsPath: u.fsPath, options });
        }
    }
    return {
        Uri: {
            file: uri,
            joinPath: (base: { fsPath: string }, ...parts: string[]) => uri([base.fsPath, ...parts].join('/')),
        },
        WorkspaceEdit,
        workspace: {
            workspaceFolders: [{ uri: uri('/home/sample/vault') }],
            getConfiguration: () => ({
                get: <T>(key: string, fallback: T): T => (disk.config[key] !== undefined ? disk.config[key] as T : fallback),
            }),
            asRelativePath: (u: { fsPath: string }) => u.fsPath.replace('/home/sample/vault/', ''),
            fs: {
                stat,
                readDirectory: async (u: { fsPath: string }) => {
                    const names: [string, number][] = [];
                    for (const f of disk.files.keys()) {
                        if (f.startsWith(`${u.fsPath}/`) && !f.slice(u.fsPath.length + 1).includes('/')) {
                            names.push([f.slice(u.fsPath.length + 1), 1]);
                        }
                    }
                    return names;
                },
                // As VS Code does it: the file is replaced, whatever it held.
                writeFile: async (u: { fsPath: string }, bytes: Uint8Array) => {
                    disk.files.set(u.fsPath, new TextDecoder().decode(bytes));
                },
            },
            // As VS Code does it: `overwrite` replaces, `ignoreIfExists` leaves the file alone,
            // and with neither an existing file fails the edit.
            applyEdit: async (edit: InstanceType<typeof WorkspaceEdit>) => {
                if (disk.refuseEdits) { return false; }
                for (const { fsPath, options } of edit.creates) {
                    if (disk.files.has(fsPath)) {
                        if (options?.overwrite) { disk.files.set(fsPath, ''); continue; }
                        if (options?.ignoreIfExists) { continue; }
                        return false;
                    }
                    disk.files.set(fsPath, '');
                }
                return true;
            },
            openTextDocument: async (u: { fsPath: string }) => {
                await stat(u);
                return { uri: u };
            },
        },
        window: {
            showTextDocument: async (doc: { uri: { fsPath: string } }) => void disk.opened.push(doc.uri.fsPath),
            showInformationMessage: (text: string) => void disk.messages.push(text),
            showErrorMessage: (text: string) => void disk.messages.push(text),
        },
    };
});

import * as vscode from 'vscode';
import { WikilinkFileService } from '../WikilinkFileService.js';
import type { IndexService, PageRow } from '../IndexService.js';

type IndexRow = { path: string; alias?: string };

/** The two calls of the index that link resolution uses, over a list of rows. */
function indexOf(rows: IndexRow[]): IndexService {
    const page = (row: IndexRow): PageRow => ({
        id: rows.indexOf(row) + 1,
        path: row.path,
        filename: row.path.split('/').pop()!,
        title: '',
        mtime: 1,
        indexed_at: 1,
    });
    return {
        isOpen: true,
        findPagesByFilename: (filename: string) =>
            rows.filter((r) => r.path.split('/').pop()!.toLowerCase() === filename.toLowerCase()).map(page),
        resolveAlias: (name: string) => {
            const row = rows.find((r) => r.alias?.toLowerCase() === name.toLowerCase());
            return row ? page(row) : undefined;
        },
    } as unknown as IndexService;
}

const folder = fc.constantFrom('', 'notes/', 'journals/', 'projects/');
const name = fc.constantFrom('Plan', 'plan', 'Secret.enc', 'Garden', '2026-12-07');
const filePath = fc.tuple(folder, name).map(([f, n]) => `${f}${n}.md`);

const world = fc.record({
    /** Files on disk, each with text of its own. */
    onDisk: fc.uniqueArray(filePath, { maxLength: 8 }),
    /** What the index holds: any paths, on disk or not, some with an alias. */
    indexed: fc.array(fc.record({ path: filePath, alias: fc.option(name, { nil: undefined }) }), { maxLength: 6 }),
    hasIndex: fc.boolean(),
    link: name,
    source: fc.constantFrom('journals/2026-12-07.md', 'notes/Garden.md', 'Garden.md', 'projects/Plan.md'),
    /** The search panel passes no source. */
    withSource: fc.boolean(),
    createInCurrentDir: fc.boolean(),
    notesFolder: fc.constantFrom('notes', '', 'projects'),
});

async function follow(w: typeof world extends fc.Arbitrary<infer T> ? T : never): Promise<void> {
    disk.files.clear();
    disk.opened.length = 0;
    disk.messages.length = 0;
    for (const p of w.onDisk) { disk.files.set(`${ROOT}/${p}`, `text of ${p}`); }
    disk.config = { createNotesInCurrentDirectory: w.createInCurrentDir, notesFolder: w.notesFolder };

    const service = new WikilinkFileService(w.hasIndex ? indexOf(w.indexed) : undefined, vscode.Uri.file(ROOT));
    const sourceUri = vscode.Uri.file(`${ROOT}/${w.source}`);
    const targetUri = service.resolveNewFileTargetUri(sourceUri, w.link);
    await service.navigateToFile(targetUri, w.link, w.withSource ? sourceUri : undefined);
}

describe('WikilinkFileService.navigateToFile', () => {
    beforeEach(() => { disk.refuseEdits = false; });

    it('never changes the bytes of a file that exists', async () => {
        await fc.assert(
            fc.asyncProperty(world, async (w) => {
                await follow(w);

                for (const p of w.onDisk) {
                    expect(disk.files.get(`${ROOT}/${p}`), p).toBe(`text of ${p}`);
                }
                // One note is opened. It is there, and a note made now is empty and said to be made.
                expect(disk.opened).toHaveLength(1);
                const made = [...disk.files.keys()].filter((f) => !w.onDisk.includes(f.slice(ROOT.length + 1)));
                expect(made.length).toBeLessThanOrEqual(1);
                expect(disk.messages).toEqual(made.length === 1 ? [`Created ${w.link}.md`] : []);
                if (made.length === 1) {
                    expect(disk.opened).toEqual(made);
                    expect(disk.files.get(made[0]!)).toBe('');
                }
            }),
            fuzz(2000),
        );
    });

    it('opens the note in the notes folder that the index does not hold, as it is', async () => {
        await follow({
            onDisk: ['notes/Secret.enc.md', 'journals/2026-12-07.md'],
            indexed: [{ path: 'journals/2026-12-07.md' }],
            hasIndex: true,
            link: 'Secret.enc',
            source: 'journals/2026-12-07.md',
            withSource: true,
            createInCurrentDir: false,
            notesFolder: 'notes',
        });

        expect(disk.files.get(`${ROOT}/notes/Secret.enc.md`)).toBe('text of notes/Secret.enc.md');
        expect(disk.opened).toEqual([`${ROOT}/notes/Secret.enc.md`]);
        expect(disk.messages).toEqual([]);
    });

    it('says so, and opens nothing, when the note cannot be made', async () => {
        disk.refuseEdits = true;
        await follow({
            onDisk: [],
            indexed: [],
            hasIndex: true,
            link: 'Plan',
            source: 'Garden.md',
            withSource: true,
            createInCurrentDir: false,
            notesFolder: 'notes',
        });

        expect(disk.files.size).toBe(0);
        expect(disk.opened).toEqual([]);
        expect(disk.messages).toEqual(['AS Notes: Plan.md could not be created.']);
    });
});
