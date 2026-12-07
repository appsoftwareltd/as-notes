import fc from 'fast-check';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * A click in the inline editor ticks a task. For any note and any place clicked, at most one
 * character changes, and it is the one between the brackets of a task item's checkbox: never
 * the `[x]` of an index, of a link's text, of code, or of a line that only looks like a task.
 * The notes are built from lines whose kind is known, and read by the real parser.
 *
 * Fixed seed and run count. `CHECKBOX_FUZZ_RUNS` and `CHECKBOX_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.CHECKBOX_FUZZ_SEED;
    return { numRuns: Number(process.env.CHECKBOX_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const edits = vi.hoisted(() => [] as { start: number; end: number; text: string }[]);

vi.mock('vscode', () => {
    class Position {
        constructor(public line: number, public character: number) { }
        translate(lines: number, characters: number) { return new Position(this.line + lines, this.character + characters); }
    }
    class Range { constructor(public start: Position, public end: Position) { } }
    class Selection { constructor(public anchor: Position, public active: Position) { } get isEmpty() { return this.anchor.line === this.active.line && this.anchor.character === this.active.character; } }
    class WorkspaceEdit {
        replace(uri: { offsetAt(p: Position): number }, range: Range, text: string) {
            edits.push({ start: uri.offsetAt(range.start), end: uri.offsetAt(range.end), text });
        }
    }
    return {
        Position, Range, Selection, WorkspaceEdit,
        workspace: {
            applyEdit: async () => true,
            getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
        },
    };
});

import * as vscode from 'vscode';
import { MarkdownParser } from '../inline-editor/parser';
import { handleCheckboxClick, taskCheckboxes } from '../inline-editor/decorator/checkbox-toggle';

let parser: MarkdownParser;
beforeAll(async () => { parser = await MarkdownParser.create(); });

/** An editor over `text` with the cursor at `offset`, as much of one as the click handler uses. */
function editorAt(text: string, offset: number) {
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) { if (text[i] === '\n') { lineStarts.push(i + 1); } }
    const positionAt = (at: number) => {
        let line = 0;
        while (line + 1 < lineStarts.length && lineStarts[line + 1]! <= at) { line++; }
        return new vscode.Position(line, at - lineStarts[line]!);
    };
    const offsetAt = (p: vscode.Position) => lineStarts[p.line]! + p.character;
    const cursor = positionAt(offset);
    const document = {
        // The stand-in for the edit reads offsets from the uri it is given.
        uri: { offsetAt },
        positionAt,
        offsetAt,
        getText: (range?: vscode.Range) => (range ? text.slice(offsetAt(range.start), offsetAt(range.end)) : text),
    };
    return { document, selection: new vscode.Selection(cursor, cursor) } as unknown as vscode.TextEditor;
}

/** What a click at `offset` does to `text`: the text afterwards. */
function click(text: string, offset: number): string {
    edits.length = 0;
    const editor = editorAt(text, offset);
    const { decorations } = parser.extractDecorationsWithScopes(text);
    const toggled = handleCheckboxClick(editor, taskCheckboxes(decorations, text));
    expect(edits.length).toBe(toggled ? 1 : 0);
    return edits.reduce((t, e) => t.slice(0, e.start) + e.text + t.slice(e.end), text);
}

const words = fc.constantFrom('water the beds', 'see matrix[x] and grid[ ]', 'read [x](https://example.test)', '`arr[x]` is set', 'call back', '[ ] again');
const box = fc.constantFrom(' ', 'x', 'X');
/** A block of the note: its lines, and where the checkboxes of its task items are. */
type Block = { lines: string[]; boxes: { line: number; column: number }[] };
const notTask = (lines: string[]): Block => ({ lines, boxes: [] });
const block: fc.Arbitrary<Block> = fc.oneof(
    // Task items
    fc.tuple(fc.constantFrom('- ', '* ', '+ ', '1. ', '1) ', '> - '), box, words).map(([mark, b, w]) => ({ lines: [`${mark}[${b}] ${w}`], boxes: [{ line: 0, column: mark.length }] })),
    fc.tuple(box, words, box, words).map(([b1, w1, b2, w2]) => ({
        lines: [`- [${b1}] ${w1}`, `  - [${b2}] ${w2}`],
        boxes: [{ line: 0, column: 2 }, { line: 1, column: 4 }],
    })),
    // Lines that hold `[x]` or `[ ]` and are not tasks
    fc.constantFrom(
        'Use matrix[x] here', '`arr[x]` and `[ ]`', '[x](https://example.test)', 'grid[ ];', '- [x]no space after it', '- text [ ] later',
        '-[ ] no space before it', '[ ] no list mark', '# [x] a heading', '\\- [ ] an escaped mark', '| [x] | [ ] |',
    ).map((line) => notTask([line])),
    fc.tuple(fc.constantFrom('```', '~~~', '```js'), box).map(([fence, b]) => notTask([fence, `- [${b}] in code`, fence.slice(0, 3)])),
    // Four spaces after a paragraph are code. (After a list item they would be an item under it.)
    fc.constant(notTask(['plain words', '', '    - [ ] indented as code'])),
);
const note = fc.tuple(fc.array(block, { minLength: 1, maxLength: 5 }), fc.constantFrom('\n', '\r\n')).map(([blocks, eol]) => {
    // A blank line between blocks, so that each is read on its own.
    const lines: string[] = [];
    const boxes: number[] = [];
    const offsetOf = (line: number) => lines.slice(0, line).reduce((sum, l) => sum + l.length + eol.length, 0);
    for (const b of blocks) {
        const first = lines.length;
        lines.push(...b.lines, '');
        for (const at of b.boxes) { boxes.push(offsetOf(first + at.line) + at.column); }
    }
    return { text: lines.join(eol), boxes };
});

describe('a click on a checkbox', () => {
    it('changes at most one character, and only the mark of a task item', () => {
        fc.assert(
            fc.property(note, fc.nat(), ({ text, boxes }, at) => {
                const offset = at % (text.length + 1);
                const after = click(text, offset);

                // The task checkbox the click is on, or right after: its `[` is at `start`.
                const start = boxes.find((b) => offset >= b && offset <= b + 3);
                if (start === undefined) {
                    expect(after).toBe(text);
                    return;
                }
                expect(text.slice(start, start + 3)).toMatch(/^\[[ xX]\]$/);
                const ticked = text[start + 1] !== ' ';
                expect(after).toBe(text.slice(0, start + 1) + (ticked ? ' ' : 'x') + text.slice(start + 2));
            }),
            fuzz(1500),
        );
    });

    it('leaves text that only looks like a checkbox alone, wherever it is clicked', () => {
        for (const line of ['Use matrix[x] here', '`arr[x]`', '[x](https://example.test)', 'grid[ ];']) {
            for (let offset = 0; offset <= line.length; offset++) {
                expect(click(line, offset), `${line} at ${offset}`).toBe(line);
            }
        }
    });

    it('ticks a task and unticks it', () => {
        expect(click('- [ ] water the beds', 3)).toBe('- [x] water the beds');
        expect(click('- [X] water the beds', 2)).toBe('- [ ] water the beds');
        expect(click('one\r\n\r\n- [x] two\r\n', 9)).toBe('one\r\n\r\n- [ ] two\r\n');
    });
});
