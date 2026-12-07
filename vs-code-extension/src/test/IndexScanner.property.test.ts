import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * What the index may hold, whichever way a file reaches it (a scan, a save, an edited buffer, a
 * toggled task): never an encrypted note, an ignored file or a file outside the notes root.
 * Decrypted text of a `.enc.md` file in the index would be plaintext on disk.
 *
 * Fixed seed and run count. `SCANNER_FUZZ_RUNS` and `SCANNER_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.SCANNER_FUZZ_SEED;
    return { numRuns: Number(process.env.SCANNER_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const editor = vi.hoisted(() => ({ documents: [] as unknown[] }));

vi.mock('vscode', () => ({
    workspace: {
        fs: { readFile: async () => Buffer.from('# text'), stat: async () => ({ mtime: 5 }) },
        get textDocuments() { return editor.documents; },
    },
}));

import * as fs from 'fs';
import * as nodePath from 'path';
import { IndexScanner } from '../IndexScanner.js';
import { reindexWorkspaceUri } from '../WikilinkRefactorService.js';

const ROOT = '/home/sample/notes';
const IGNORED = 'Archive/';

function scannerWith(indexed: string[]) {
    const index = { indexFileContent: (path: string) => void indexed.push(path) };
    const ignore = { isIgnored: (path: string) => path.startsWith(IGNORED) };
    return new IndexScanner(index as never, { fsPath: ROOT } as never, ignore as never);
}

const folder = fc.constantFrom('', 'Archive/', 'Journal/', 'Deep/er/');
const base = fc.constantFrom('Plan', 'Archive', 'notes', 'x.enc', 'X.ENC');
const ext = fc.constantFrom('.md', '.MD', '.enc.md', '.Enc.Md', '.markdown');
const root = fc.constantFrom(ROOT, `${ROOT}2`, '/home/sample', '/tmp');

describe('IndexScanner', () => {
    it('indexes a file and a buffer exactly when the index may hold it', async () => {
        await fc.assert(
            fc.asyncProperty(root, folder, base, ext, async (r, f, b, e) => {
                const path = `${f}${b}${e}`;
                const uri = { fsPath: `${r}/${path}` } as never;
                const allowed = r === ROOT && !path.toLowerCase().endsWith('.enc.md') && !path.startsWith(IGNORED);

                const fromDisk: string[] = [];
                await scannerWith(fromDisk).indexFile(uri);
                expect(fromDisk).toEqual(allowed ? [path] : []);

                const fromBuffer: string[] = [];
                expect(scannerWith(fromBuffer).indexBuffer({ uri, getText: () => 'x' }, 1)).toBe(allowed);
                expect(fromBuffer).toEqual(allowed ? [path] : []);

                // After a rename or a merge, a file is indexed again from its editor when it
                // is open (a decrypted note is open as plain text) and from disk when not.
                for (const open of [true, false]) {
                    const after: string[] = [];
                    editor.documents = open ? [{ uri: { fsPath: `${r}/${path}`, toString: () => `file://${r}/${path}` }, getText: () => 'x' }] : [];
                    const reindexed = { fsPath: `${r}/${path}`, toString: () => `file://${r}/${path}` } as never;
                    await reindexWorkspaceUri(reindexed, { indexScanner: scannerWith(after) });
                    expect(after).toEqual(allowed ? [path] : []);
                }
            }),
            fuzz(500),
        );
    });

    it('is the only code that writes a page or removes one', () => {
        // The rule above holds for what goes through the scanner. A call to the index from
        // anywhere else goes round it: an encrypted, ignored or outside file could be indexed,
        // and a removal would not stop a read of the file that is still running.
        const src = nodePath.join(__dirname, '..');
        const offenders = fs.readdirSync(src)
            .filter((file) => file.endsWith('.ts') && file !== 'IndexScanner.ts' && file !== 'IndexService.ts')
            .filter((file) => /\.(indexFileContent|removePage)\(/.test(fs.readFileSync(nodePath.join(src, file), 'utf-8')));
        expect(
            offenders,
            'Index a file with IndexScanner.indexFile or indexBuffer, and remove one with forgetFile or forgetFolder, not with IndexService directly',
        ).toEqual([]);
    });
});
