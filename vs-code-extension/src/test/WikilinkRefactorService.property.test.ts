import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * Renaming links across files. For any text and any set of renames (links nested in links,
 * several on a line, names that differ only in case), each renamed link becomes its new name
 * and every other character stays where it was, line endings included. A file that is open is
 * changed by edits that never overlap, and gives the same text as a file that is closed.
 *
 * Fixed seed and run count. `REFACTOR_FUZZ_RUNS` and `REFACTOR_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.REFACTOR_FUZZ_SEED;
    return { numRuns: Number(process.env.REFACTOR_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

type Replace = { line: number; start: number; end: number; text: string };

const editor = vi.hoisted(() => ({
    documents: [] as unknown[],
    closed: new Map<string, string>(),
    written: new Map<string, string>(),
    replaces: [] as { line: number; start: number; end: number; text: string }[],
    applied: 0,
}));

vi.mock('vscode', () => ({
    Range: class {
        constructor(public startLine: number, public startChar: number, public endLine: number, public endChar: number) { }
    },
    WorkspaceEdit: class {
        replace(_uri: unknown, range: { startLine: number; startChar: number; endLine: number; endChar: number }, text: string) {
            if (range.startLine !== range.endLine) { throw new Error('an edit crosses a line'); }
            editor.replaces.push({ line: range.startLine, start: range.startChar, end: range.endChar, text });
        }
    },
    workspace: {
        get textDocuments() { return editor.documents; },
        findFiles: async () => { throw new Error('the whole workspace must not be searched'); },
        applyEdit: async () => { editor.applied++; return true; },
        fs: {
            readFile: async (uri: { fsPath: string }) => new TextEncoder().encode(editor.closed.get(uri.fsPath)!),
            writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => void editor.written.set(uri.fsPath, new TextDecoder().decode(bytes)),
        },
    },
}));

import { WikilinkService } from 'as-notes-common';
import { updateLinksInWorkspace } from '../WikilinkRefactorService.js';

/** A line as it was built: text, and links that hold text and links. */
type Part = string | { link: Part[] };

const render = (parts: Part[]): string =>
    parts.map((p) => (typeof p === 'string' ? p : `[[${render(p.link)}]]`)).join('');

/**
 * The line after the renames, worked out from how the line was built and not from offsets in
 * it: a link whose name is renamed becomes the new name whole, any other link keeps its own
 * text and has the links inside it renamed.
 */
function renamed(parts: Part[], renames: Map<string, string>): string {
    return parts.map((p) => {
        if (typeof p === 'string') { return p; }
        const to = renames.get(render(p.link).toLowerCase());
        return to === undefined ? `[[${renamed(p.link, renames)}]]` : `[[${to}]]`;
    }).join('');
}

const word = fc.constantFrom('Plan', 'plan', 'Garden', 'Inner page', 'x', 'soil', 'Outer');
const plain = fc.constantFrom(' ', 'see ', ' tail text', ', ', 'a [b] c ', '');
const { part } = fc.letrec<{ part: Part; link: Part }>((tie) => ({
    link: fc.array(fc.oneof({ depthSize: 'small' }, word, plain, tie('link')), { minLength: 1, maxLength: 3 })
        .filter((inner) => render(inner as Part[]).trim() !== '')
        // Two links back to back make `[[[[`, which reads as something else.
        .map((inner) => ({ link: (inner as Part[]).flatMap((p, i) => (i > 0 && typeof p !== 'string' ? [' ', p] : [p])) })),
    part: fc.oneof(plain, word, tie('link')),
}));
const line = fc.array(part, { maxLength: 5 })
    .map((parts) => parts.flatMap((p, i) => (i > 0 && typeof p !== 'string' ? [' ', p] : [p])));

/** Every link name in the lines, nested ones too. */
function linkNames(parts: Part[]): string[] {
    return parts.flatMap((p) => (typeof p === 'string' ? [] : [render(p.link), ...linkNames(p.link)]));
}

const scenario = fc.array(line, { minLength: 1, maxLength: 5 }).chain((lines) => {
    const names = [...new Set(lines.flatMap(linkNames))];
    return fc.record({
        lines: fc.constant(lines),
        endings: fc.array(fc.constantFrom('\n', '\r\n'), { minLength: lines.length - 1, maxLength: lines.length - 1 }),
        renames: names.length === 0
            ? fc.constant([] as { oldPageName: string; newPageName: string }[])
            : fc.uniqueArray(
                fc.record({
                    oldPageName: fc.constantFrom(...names).chain((n) => fc.constantFrom(n, n.toUpperCase(), n.toLowerCase())),
                    newPageName: fc.constantFrom('New', 'A much longer new name', 'N', 'In [[Deep]] er'),
                }),
                { maxLength: 3, selector: (r) => r.oldPageName.toLowerCase() },
            ),
    });
});

/** The document after the edits, which must lie on one line each and not overlap. */
function applyReplaces(lines: string[], replaces: Replace[]): string[] {
    return lines.map((text, index) => {
        const mine = replaces.filter((r) => r.line === index).sort((a, b) => a.start - b.start);
        let out = '';
        let at = 0;
        for (const r of mine) {
            expect(r.start, 'edits overlap').toBeGreaterThanOrEqual(at);
            expect(r.end).toBeLessThanOrEqual(text.length);
            out += text.slice(at, r.start) + r.text;
            at = r.end;
        }
        return out + text.slice(at);
    });
}

describe('updateLinksInWorkspace', () => {
    it('renames each renamed link, nested or not, and changes nothing else', async () => {
        await fc.assert(
            fc.asyncProperty(scenario, async ({ lines, endings, renames }) => {
                const texts = lines.map(render);
                const lookup = new Map(renames.map((r) => [r.oldPageName.toLowerCase(), r.newPageName]));
                const expected = lines.map((l) => renamed(l, lookup));
                const join = (ls: string[]) => ls.map((l, i) => l + (endings[i] ?? '')).join('');

                const closedUri = { fsPath: '/notes/Closed.md', toString: () => 'file:///notes/Closed.md' };
                const openUri = { fsPath: '/notes/Open.md', toString: () => 'file:///notes/Open.md' };
                editor.closed.clear();
                editor.written.clear();
                editor.replaces.length = 0;
                editor.applied = 0;
                editor.closed.set(closedUri.fsPath, join(texts));
                editor.documents = [{ uri: openUri, lineCount: texts.length, lineAt: (i: number) => ({ text: texts[i] }) }];

                const affected = await updateLinksInWorkspace(new WikilinkService(), renames, {
                    candidateUris: [closedUri as never, openUri as never],
                });

                const changes = expected.some((l, i) => l !== texts[i]);
                // The file that is closed: written once when a link changed, and never otherwise.
                expect(editor.written.get(closedUri.fsPath)).toBe(changes ? join(expected) : undefined);
                // The file that is open: the same text, by edits that do not overlap.
                expect(applyReplaces(texts, editor.replaces)).toEqual(expected);
                expect(editor.applied).toBe(changes ? 1 : 0);
                expect(affected.map((u) => u.fsPath).sort()).toEqual(changes ? ['/notes/Closed.md', '/notes/Open.md'] : []);
            }),
            fuzz(1500),
        );
    });
});
