import fc from 'fast-check';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * What the inline editor's parser may hand the decorator, for any note. Every range lies in the
 * text and runs forwards (a range that runs backwards is turned round by VS Code, and a "hide"
 * range then hides text it was never meant for). A note with CRLF line endings is decorated as
 * the same note with LF. Inside a code block only code is decorated. And the time to parse
 * grows with the note, not with its square.
 *
 * The notes are lines of markdown put together at random: list items, fences opened and not
 * closed, quotes, links, code, mentions, tables.
 *
 * Fixed seed and run count. `PARSER_FUZZ_RUNS` and `PARSER_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.PARSER_FUZZ_SEED;
    return { numRuns: Number(process.env.PARSER_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

vi.mock('vscode', () => ({
    workspace: { getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }) },
}));

import { MarkdownParser, type ParseResult } from '../inline-editor/parser';
import { mapNormalizedToOriginal } from '../inline-editor/position-mapping';
import { NO_OP_LOGGER, setActiveLogger } from '../LogService.js';

let parser: MarkdownParser;
const parseErrors: string[] = [];

beforeAll(async () => {
    parser = await MarkdownParser.create();
    setActiveLogger({ ...NO_OP_LOGGER, error: (_tag: string, message: string) => void parseErrors.push(message), info() { }, warn() { } } as never);
});
afterEach(() => { parseErrors.length = 0; });

/**
 * Parse, and fail on a parser that threw. One failure is let through: under Vitest micromark
 * loads its development build, which stops on an assertion of its own for a list mark followed
 * by a line break and a checkbox (`-\n[x] y`). The build the extension ships does not have it.
 */
function parse(text: string): ParseResult {
    const result = parser.extractDecorationsWithScopes(text);
    const unexpected = parseErrors.filter((message) => !message.includes('Expected value to be truthy'));
    expect(unexpected).toEqual([]);
    return result;
}

const prefix = fc.constantFrom('', '', '', '- ', '  - ', '* ', '1. ', '> ', '> - ', '- [ ] ', '- [x] ', '    ', '# ', '### ');
const body = fc.constantFrom(
    '', 'plain words', '**bold** and *it*', '`a` **b** #12 @userN', '```', '```js', '```mermaid', '~~~', '````', 'let a = 1;',
    '[plan](Garden%20plan.md)', '![photo|300](img.png)', '![](x.png)', '[[Sample Page]]', '---', '***', '| a | b |', '| - | - |',
    'x```', '$a + b$', '~~gone~~', 'https://example.test/a_b_', '@org/team @user/repo#456', '<b>html</b>', 'graph TD; A-->B', ':smile:',
    '[x] y', '==mark==', 'a  ', '\\*not it\\*', '<!-- note -->', '[^1]: note',
);
const line = fc.tuple(prefix, body).map(([p, b]) => p + b);
const note = fc.tuple(fc.boolean(), fc.array(line, { maxLength: 14 })).map(([frontmatter, lines]) =>
    (frontmatter ? ['---', 'title: Sample', '---', ...lines] : lines).join('\n'));

/** Every range of a parse, with what it is. */
function ranges(result: ParseResult): { what: string; start: number; end: number }[] {
    return [
        ...result.decorations.map((d) => ({ what: `decoration ${d.type}`, start: d.startPos, end: d.endPos })),
        ...result.scopes.map((s) => ({ what: `scope ${s.kind}`, start: s.startPos, end: s.endPos })),
        ...result.mermaidBlocks.map((m) => ({ what: 'mermaid block', start: m.startPos, end: m.endPos })),
        ...result.mathRegions.map((m) => ({ what: 'math region', start: m.startPos, end: m.endPos })),
        ...result.standaloneImages.map((i) => ({ what: 'image', start: i.startPos, end: i.endPos })),
    ];
}

describe('the inline editor parser', () => {
    it('gives only ranges that lie in the text and run forwards', () => {
        fc.assert(
            fc.property(note, (text) => {
                for (const r of ranges(parse(text))) {
                    expect(Number.isInteger(r.start) && Number.isInteger(r.end), r.what).toBe(true);
                    expect(r.start, `${r.what} ${r.start}..${r.end}`).toBeGreaterThanOrEqual(0);
                    expect(r.end, `${r.what} ${r.start}..${r.end}`).toBeGreaterThanOrEqual(r.start);
                    expect(r.end, `${r.what} ${r.start}..${r.end}`).toBeLessThanOrEqual(text.length);
                }
            }),
            fuzz(3000),
        );
    });

    it('decorates no text after a fence that is opened on a bullet line and not closed', () => {
        const text = '- ```js\nlet a = 1;\n```';
        const result = parse(text);
        // The code block of the bullet ends with the bullet's line. Nothing reaches past it
        // from there, and nothing runs backwards.
        for (const r of ranges(result)) {
            expect(r.end, r.what).toBeGreaterThanOrEqual(r.start);
            if (r.start < 7) { expect(r.end, r.what).toBeLessThanOrEqual(8); }
        }
        expect(result.decorations.filter((d) => d.type === 'hide' && d.startPos >= 7 && d.startPos < 19)).toEqual([]);
    });

    it('decorates a note with CRLF line endings as it does the same note with LF', () => {
        fc.assert(
            fc.property(note, (text) => {
                const lf = parse(text);
                const original = text.replace(/\n/g, '\r\n');
                const crlf = parse(original);
                expect(crlf).toEqual(lf);
                // And each range is the same text in the document as in what the parser read.
                for (const r of ranges(crlf)) {
                    const inDocument = original.slice(mapNormalizedToOriginal(r.start, original), mapNormalizedToOriginal(r.end, original));
                    expect(inDocument.replace(/\r\n/g, '\n'), r.what).toBe(text.slice(r.start, r.end));
                }
            }),
            fuzz(1500),
        );
    });

    it('decorates only code inside a code block', () => {
        const codeOnly = new Set(['codeBlock', 'codeBlockLanguage', 'code', 'transparent', 'hide']);
        fc.assert(
            fc.property(note, (text) => {
                const result = parse(text);
                const blocks = result.scopes.filter((s) => s.kind === 'codeBlock');
                for (const d of result.decorations) {
                    if (codeOnly.has(d.type)) { continue; }
                    const inside = blocks.find((b) => d.startPos >= b.startPos && d.endPos <= b.endPos);
                    expect(inside, `${d.type} ${d.startPos}..${d.endPos} in ${JSON.stringify(text)}`).toBeUndefined();
                }
            }),
            fuzz(3000),
        );
    });

    it('parses a large note in time that grows with the note, not its square', () => {
        const noteOf = (items: number) => Array.from({ length: items }, (_, i) => `- \`a\` **b** #12 @user${i} ![](x.png)`).join('\n');
        const time = (text: string) => {
            const started = performance.now();
            parser.extractDecorationsWithScopes(text);
            return performance.now() - started;
        };
        // The first parse pays for remark being loaded and compiled: it is not timed.
        time(noteOf(500));
        const best = (items: number) => Math.min(time(noteOf(items)), time(noteOf(items)));

        const small = best(2000);
        const large = best(8000);
        // Four times the note in sixteen times the time is what the scans gave that looked
        // through every code range or every decoration for each mention, image and code span.
        expect(large).toBeLessThan(8 * small + 200);
    }, 60_000);
});
