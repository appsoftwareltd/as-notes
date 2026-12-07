import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * The index against the notes folder while handlers overlap. Files are made, saved, edited,
 * deleted and renamed, folders are deleted and scans run, and each handler's disk reads are
 * answered in an order fast-check's scheduler picks, with what the disk held when the question
 * was asked: an answer can be old by the time it arrives. When everything has settled the
 * index holds exactly the files that exist, each with its latest text.
 *
 * Fixed seed and run count. `SCANNER_FUZZ_RUNS` and `SCANNER_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.SCANNER_FUZZ_SEED;
    return { numRuns: Number(process.env.SCANNER_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const ROOT = '/home/sample/notes';

/** A disk in memory. A question is answered later, from what the disk held when it was asked. */
const disk = vi.hoisted(() => ({
    files: new Map<string, { text: string; mtime: number }>(),
    now: 0,
    wait: async (): Promise<void> => undefined,
}));

vi.mock('vscode', () => {
    const notFound = () => Object.assign(new Error('file not found'), { code: 'FileNotFound' });
    const answer = async <T>(read: () => T): Promise<T> => {
        let result: T;
        let failure: unknown;
        try { result = read(); } catch (err) { failure = err; }
        await disk.wait();
        if (failure) { throw failure; }
        return result!;
    };
    return {
        RelativePattern: class { constructor(public base: unknown, public pattern: string) { } },
        workspace: {
            findFiles: () => answer(() => [...disk.files.keys()].map((p) => ({ fsPath: `/home/sample/notes/${p}` }))),
            fs: {
                readFile: (uri: { fsPath: string }) => answer(() => {
                    const file = disk.files.get(uri.fsPath.slice('/home/sample/notes/'.length));
                    if (!file) { throw notFound(); }
                    return Buffer.from(file.text);
                }),
                stat: (uri: { fsPath: string }) => answer(() => {
                    const file = disk.files.get(uri.fsPath.slice('/home/sample/notes/'.length));
                    if (!file) { throw notFound(); }
                    return { mtime: file.mtime };
                }),
            },
        },
    };
});

import { IndexScanner } from '../IndexScanner.js';

/** The index as the scanner uses it: pages by path, with the text and the time they were indexed. */
function fakeIndex() {
    const pages = new Map<string, { path: string; text: string; indexed_at: number }>();
    return {
        pages,
        indexFileContent: (path: string, _filename: string, text: string) => void pages.set(path, { path, text, indexed_at: ++disk.now }),
        removePage: (path: string) => void pages.delete(path),
        getAllPages: () => [...pages.values()],
        getPageByPath: (path: string) => pages.get(path),
    };
}

const PATHS = ['a.md', 'b.md', 'Dir/c.md', 'Dir/d.md'];
const path = fc.constantFrom(...PATHS);
const action = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('create' as const), path }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('save' as const), path }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('edit' as const), path }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('delete' as const), path }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('rename' as const), path, to: path }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('deleteFolder' as const) }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('scan' as const) }) },
);

describe('IndexScanner with handlers that overlap', () => {
    it('ends with a page for each file that exists, holding its latest text, and no other page', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(action, { minLength: 1, maxLength: 12 }), async (s, actions) => {
                disk.files.clear();
                disk.now = 0;
                disk.wait = () => s.schedule(Promise.resolve());
                const index = fakeIndex();
                const scanner = new IndexScanner(index as never, { fsPath: ROOT } as never);
                const uri = (p: string) => ({ fsPath: `${ROOT}/${p}` }) as never;
                /** The text each file's page should end with: what was last written or typed. */
                const latest = new Map<string, string>();
                const handlers: Promise<unknown>[] = [];
                // A handler whose file went away before its read was answered fails, as it does in
                // the extension, which logs it.
                const run = (handler: Promise<unknown>) => void handlers.push(handler.catch(() => undefined));
                let version = 0;
                const write = (p: string, text: string) => { disk.files.set(p, { text, mtime: ++disk.now }); latest.set(p, text); };

                // What each event does to the disk, then what the extension's handler for it does.
                const perform = (a: typeof actions[number]) => {
                    if (a.kind === 'create' && !disk.files.has(a.path)) {
                        write(a.path, `v${++version}`);
                        run(scanner.indexFile(uri(a.path)));
                    } else if (a.kind === 'save' && disk.files.has(a.path)) {
                        write(a.path, `v${++version}`);
                        run(scanner.indexFile(uri(a.path)));
                    } else if (a.kind === 'edit' && disk.files.has(a.path)) {
                        // The live job at its last step: the file exists, the buffer is indexed.
                        const text = `v${++version}`;
                        latest.set(a.path, text);
                        scanner.indexBuffer({ uri: uri(a.path), getText: () => text }, ++disk.now);
                    } else if (a.kind === 'delete' && disk.files.has(a.path)) {
                        disk.files.delete(a.path);
                        scanner.forgetFile(a.path);
                    } else if (a.kind === 'rename' && disk.files.has(a.path) && !disk.files.has(a.to)) {
                        // The file moves as it is on disk. Text typed and not saved stays behind here.
                        const { text } = disk.files.get(a.path)!;
                        disk.files.delete(a.path);
                        write(a.to, text);
                        scanner.forgetFile(a.path);
                        run(scanner.indexFile(uri(a.to)));
                    } else if (a.kind === 'deleteFolder') {
                        for (const p of [...disk.files.keys()]) { if (p.startsWith('Dir/')) { disk.files.delete(p); } }
                        scanner.forgetFolder('Dir');
                        run(scanner.staleScan());
                    } else if (a.kind === 'scan') {
                        run(scanner.staleScan());
                    }
                };

                // Events come one after another. Their handlers' reads are answered in any order.
                s.scheduleSequence(actions.map((a) => async () => perform(a)));
                // A handler asks the disk again once it has an answer: go on until none is asking.
                do {
                    await s.waitAll();
                    await new Promise((resolve) => setImmediate(resolve));
                } while (s.count() > 0);
                await Promise.all(handlers);

                expect([...index.pages.keys()].sort()).toEqual([...disk.files.keys()].sort());
                for (const [p, page] of index.pages) {
                    expect(page.text, p).toBe(latest.get(p));
                }
            }),
            fuzz(1500),
        );
    });
});
