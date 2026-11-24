import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatOutlinerFencePaste, formatOutlinerPaste, moveOutlinerBranch, getOutlinerBranchRange, toggleOutlinerTodoLine } from '../OutlinerService.js';

/**
 * Outliner mode must never lose or reorder what a person wrote: pasting keeps the text on both
 * sides of the cursor, indenting a branch moves it as one, and outdenting puts it back.
 *
 * Fixed seed and run count. `OUTLINER_FUZZ_RUNS` and `OUTLINER_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.OUTLINER_FUZZ_SEED;
    return { numRuns: Number(process.env.OUTLINER_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const words = fc.oneof({ weight: 8, arbitrary: fc.stringMatching(/^[A-Za-z0-9]{1,6}( [A-Za-z0-9]{1,6}){0,2}$/) }, { weight: 1, arbitrary: fc.constantFrom('[x](page.md)', '[[Sample Page]]') });
const bullet = fc.tuple(fc.constantFrom('', '  ', '    '), fc.constantFrom('- ', '- [ ] ', '- [x] '), fc.option(words, { nil: '' })).map(([i, b, t]) => ({ line: i + b + t, prefix: i + b, text: t }));
const squash = (s: string) => s.replace(/\s+/g, '');

describe('formatOutlinerPaste', () => {
    it('keeps the text before and after the cursor and every pasted line, in order', () => {
        fc.assert(
            fc.property(bullet, fc.nat(), fc.array(fc.oneof(words, fc.constantFrom('', '  ')), { minLength: 2, maxLength: 5 }), fc.constantFrom('\n', '\r\n'), (b, at, pasted, eol) => {
                const cursor = at % (b.line.length + 1);
                const result = formatOutlinerPaste(b.line, cursor, pasted.join(eol));
                if (result === null) {
                    expect(pasted.every((p) => p.trim() === '')).toBe(true);
                    return;
                }
                const split = Math.max(0, cursor - b.prefix.length);
                const lines = result.text.split('\n');
                // Every line is a bullet at the same indentation, and no bullet mark is in the text
                const indent = /^\s*/.exec(b.line)![0];
                for (const l of lines) expect(l).toMatch(new RegExp(`^${indent}- (\\[[ x]\\] )?[A-Za-z0-9]?`));
                const texts = lines.map((l) => l.slice(indent.length).replace(/^- (\[[ x]\] )?/, ''));
                expect(squash(texts.join(''))).toBe(squash(b.text.slice(0, split) + pasted.join('') + b.text.slice(split)));
            }),
            fuzz(2000),
        );
    });
});

describe('formatOutlinerFencePaste', () => {
    it('puts the least indented line on the boundary and keeps the shape of the rest', () => {
        fc.assert(
            fc.property(fc.integer({ min: 0, max: 8 }), fc.array(fc.tuple(fc.nat({ max: 6 }), fc.option(words, { nil: '' })), { minLength: 1, maxLength: 6 }), (boundary, rows) => {
                const pasted = rows.map(([n, t]) => (t ? ' '.repeat(n) + t : ''));
                const out = formatOutlinerFencePaste(boundary, pasted.join('\n')).split('\n');
                expect(out.map((l) => l.trim())).toEqual(pasted.map((l) => l.trim()));
                const indents = (ls: string[]) => ls.filter(Boolean).map((l) => l.search(/\S/));
                const least = Math.min(...indents(pasted));
                expect(indents(out)).toEqual(indents(pasted).map((n) => n - least + boundary));
            }),
            fuzz(1000),
        );
    });
});

const outline = fc.array(fc.tuple(fc.nat({ max: 3 }), words), { minLength: 1, maxLength: 8 }).map((rows) => {
    let depth = -1;
    return rows.map(([d, t]) => {
        depth = Math.min(d, depth + 1);
        return `${'    '.repeat(depth)}- ${t}`;
    });
});

describe('moveOutlinerBranch', () => {
    it('indents a branch as one, touches nothing else, and outdenting undoes it', () => {
        fc.assert(
            fc.property(outline, fc.nat(), (lines, at) => {
                const i = at % lines.length;
                const range = getOutlinerBranchRange(lines, i)!;
                const moved = moveOutlinerBranch(lines, i, 4, 'indent')!;
                moved.lines.forEach((l, n) => {
                    const inside = n >= range.startLine && n <= range.endLine;
                    expect(l).toBe(inside ? ' '.repeat(moved.appliedIndentDelta) + lines[n] : lines[n]);
                });
                if (moved.appliedIndentDelta > 0) {
                    expect(moveOutlinerBranch(moved.lines, i, 4, 'outdent')!.lines).toEqual(lines);
                }
            }),
            fuzz(1000),
        );
    });
});

describe('toggleOutlinerTodoLine', () => {
    it('returns to a plain or unchecked bullet with its text after three toggles', () => {
        fc.assert(
            fc.property(bullet.filter((b) => b.text !== ''), (b) => {
                const three = toggleOutlinerTodoLine(toggleOutlinerTodoLine(toggleOutlinerTodoLine(b.line)));
                expect(three).toBe(b.line);
            }),
            fuzz(500),
        );
    });
});
