import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatOutlinerFencePaste, formatOutlinerPaste, moveOutlinerBranch, getOutlinerBranchRange, planOutlinerPaste, toggleOutlinerTodoLine } from '../OutlinerService.js';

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

/** An outline as it is copied: depth, bullet mark, optional checkbox, text. The first row is the shallowest. */
const pastedOutline = fc.array(
    fc.tuple(fc.nat({ max: 3 }), fc.constantFrom('-', '*', '+'), fc.constantFrom('', '[ ] ', '[x] ', '[X] '), fc.stringMatching(/^[A-Za-z0-9]{1,6}$/)),
    { minLength: 2, maxLength: 7 },
).map((rows) => {
    let depth = -1;
    return rows.map(([d, mark, box, text]) => {
        depth = depth === -1 ? 0 : Math.min(d, depth + 1);
        return { depth, mark, box, text };
    });
});

describe('formatOutlinerPaste with pasted bullets', () => {
    it('makes one bullet of each pasted bullet, nested as it was, with its own checkbox', () => {
        fc.assert(
            fc.property(
                pastedOutline,
                fc.constantFrom('', '  ', '    '),
                fc.constantFrom('- ', '- [ ] ', '- [x] '),
                fc.constantFrom('  ', '    ', '\t'),
                fc.constantFrom('', '      '),
                fc.constantFrom('\n', '\r\n'),
                (rows, lineIndent, linePrefix, unit, copiedFrom, eol) => {
                    // As copied from somewhere deep in a page: every row carries `copiedFrom`.
                    const clipboard = rows.map((r) => `${copiedFrom}${unit.repeat(r.depth)}${r.mark} ${r.box}${r.text}`).join(eol);
                    const line = lineIndent + linePrefix;
                    const result = formatOutlinerPaste(line, line.length, clipboard)!;
                    const out = result.text.split('\n');

                    expect(out).toHaveLength(rows.length);
                    const lineBox = linePrefix.slice(2);
                    out.forEach((text, i) => {
                        const row = rows[i]!;
                        const pastedBox = row.box.toLowerCase();
                        // The line pasted onto keeps its own checkbox when it has one; a pasted
                        // bullet keeps its own; a plain one takes the kind of the line.
                        const box = i === 0
                            ? (lineBox || pastedBox)
                            : (pastedBox || (lineBox ? '[ ] ' : ''));
                        expect(text).toBe(`${lineIndent}${unit.repeat(row.depth)}- ${box}${row.text}`);
                    });
                },
            ),
            fuzz(1500),
        );
    });
});

describe('planOutlinerPaste', () => {
    const page = ['- one', '    - two words', '    - three', '- four'];

    it('replaces the selected text, across lines too, and keeps what is outside it', () => {
        fc.assert(
            fc.property(fc.nat(3), fc.nat(), fc.nat(3), fc.nat(), fc.array(words, { minLength: 2, maxLength: 4 }), (lineA, atA, lineB, atB, pasted) => {
                const a = { line: lineA, character: atA % (page[lineA]!.length + 1) };
                const b = { line: lineB, character: atB % (page[lineB]!.length + 1) };
                const [start, end] = a.line < b.line || (a.line === b.line && a.character <= b.character) ? [a, b] : [b, a];
                const plan = planOutlinerPaste(page, start, end, pasted.join('\n'))!;

                expect(plan.startLine).toBe(start.line);
                expect(plan.endLine).toBe(end.line);
                // Outside the selection nothing is lost: the text before it and after it is
                // there, around every pasted line, in order.
                const prefix = /^\s*- /.exec(page[start.line]!)![0];
                const before = page[start.line]!.slice(prefix.length, Math.max(start.character, prefix.length));
                const after = page[end.line]!.slice(end.line === start.line ? Math.max(end.character, prefix.length) : end.character);
                const texts = plan.text.split('\n').map((l) => l.replace(/^\s*- (\[[ x]\] )?/, ''));
                expect(squash(texts.join(''))).toBe(squash(before + pasted.join('') + after));
                for (const l of plan.text.split('\n')) { expect(l.startsWith(/^\s*/.exec(page[start.line]!)![0] + '- ')).toBe(true); }
            }),
            fuzz(1000),
        );
    });

    it('leaves a paste of one line, and a paste that does not start on a bullet, to the editor', () => {
        expect(planOutlinerPaste(page, { line: 0, character: 3 }, { line: 0, character: 5 }, 'word')).toBeNull();
        expect(planOutlinerPaste(['plain text', '- one'], { line: 0, character: 2 }, { line: 1, character: 3 }, 'a\nb')).toBeNull();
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
