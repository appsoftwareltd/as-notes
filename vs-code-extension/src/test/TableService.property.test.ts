import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import {
    addColumns, addRows, formatTable, removeColumnsLeft, removeColumnsRight, removeCurrentColumn,
    removeCurrentRow, removeRowsAbove, removeRowsBelow, generateTable,
} from '../TableService.js';

/**
 * The table commands, checked with markdown-it as the reader: after a command, the rendered
 * table must be the old one with exactly the rows or columns asked for added or removed, and
 * every other cell and every column's alignment kept. Tables may have escaped pipes, alignment
 * colons, indentation, uneven padding, rows of dashes and rows with cells missing.
 *
 * Fixed seed and run count. `TABLE_FUZZ_RUNS` and `TABLE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.TABLE_FUZZ_SEED;
    return { numRuns: Number(process.env.TABLE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

interface Rendered { header: string[]; align: string[]; rows: string[][] }

const md = new MarkdownIt('default', { typographer: false });

/** The one table markdown-it sees in the text, or null. */
function render(lines: string[]): Rendered | null {
    const tokens = md.parse(lines.join('\n'), {});
    if (tokens.filter((t) => t.type === 'table_open').length !== 1) { return null; }
    const rows: string[][] = [];
    const align: string[] = [];
    tokens.forEach((t, i) => {
        if (t.type === 'tr_open') { rows.push([]); }
        if (t.type === 'th_open') { align.push(String(t.attrGet('style') ?? '')); }
        if (t.type === 'th_open' || t.type === 'td_open') { rows.at(-1)!.push(tokens[i + 1]!.content); }
    });
    return { header: rows[0]!, align, rows: rows.slice(1) };
}

const cellText = fc.oneof(
    { weight: 6, arbitrary: fc.stringMatching(/^[a-zA-Z0-9]{0,10}$/) },
    { weight: 2, arbitrary: fc.constantFrom('x \\| y', '\\|', '[[Sample Page]]', '**bold**', '日本', 'a  b') },
    { weight: 1, arbitrary: fc.constantFrom('---', '-', ':-:', '--') },
);
const alignment = fc.constantFrom('---', ':---', '---:', ':---:', '-------', ':-:');
const pad = fc.constantFrom('', ' ', '   ');

const table = fc
    .record({ cols: fc.integer({ min: 1, max: 5 }), rows: fc.integer({ min: 0, max: 5 }), indent: fc.constantFrom('', '  '), before: fc.boolean(), after: fc.boolean() })
    .chain(({ cols, rows, indent, before, after }) =>
        fc.record({
            indent: fc.constant(indent),
            before: fc.constant(before),
            after: fc.constant(after),
            header: fc.array(cellText, { minLength: cols, maxLength: cols }),
            align: fc.array(alignment, { minLength: cols, maxLength: cols }),
            rows: fc.array(fc.array(cellText, { minLength: cols, maxLength: cols }).chain((cells) => fc.integer({ min: 1, max: cols }).map((n) => cells.slice(0, n))), { minLength: rows, maxLength: rows }),
            pads: fc.infiniteStream(pad),
        }),
    )
    .map(({ indent, before, after, header, align, rows, pads }) => {
        const line = (cells: string[]) => `${indent}|${cells.map((c) => pads.next().value + c + ' ').join('|')}|`;
        const lines = [line(header), line(align), ...rows.map(line)];
        const start = before ? 2 : 0;
        return { lines: [...(before ? ['Text before.', ''] : []), ...lines, ...(after ? ['', 'Text after.'] : [])], start, count: lines.length, cols: header.length };
    })
    .filter(({ lines, cols, count }) => {
        const seen = render(lines);
        return seen !== null && seen.header.length === cols && seen.rows.length === count - 2;
    });

const at = fc.record({ line: fc.nat(), char: fc.nat({ max: 60 }), count: fc.integer({ min: 1, max: 3 }) });

/** The document after an edit. */
function applied(lines: string[], edit: { startLine: number; endLine: number; newText: string }): string[] {
    return [...lines.slice(0, edit.startLine), ...edit.newText.split('\n'), ...lines.slice(edit.endLine + 1)];
}

/** The column the cursor is in: the cells whose pipes, not counting escaped ones, are before it. */
function columnAt(line: string, char: number): number {
    const before = line.slice(0, char).replace(/\\\|/g, '  ');
    return Math.max(0, before.split('|').length - 2);
}

const without = (cells: string[], gone: (c: number) => boolean) => cells.filter((_, c) => !gone(c));

describe('table commands', () => {
    it('format: the rendered table does not change, and formatting again changes nothing', () => {
        fc.assert(
            fc.property(table, at, (t, where) => {
                const cursor = t.start + (where.line % t.count);
                const once = applied(t.lines, formatTable(t.lines, cursor)!);
                expect(render(once)).toEqual(render(t.lines));
                expect(applied(once, formatTable(once, cursor)!)).toEqual(once);
            }),
            fuzz(1500),
        );
    });

    it('add columns: puts empty columns right of the cursor and keeps the rest', () => {
        fc.assert(
            fc.property(table, at, (t, where) => {
                const cursor = t.start + (where.line % t.count);
                const col = Math.min(columnAt(t.lines[cursor]!, where.char), t.cols - 1);
                const was = render(t.lines)!;
                const is = render(applied(t.lines, addColumns(t.lines, cursor, where.char, where.count)!))!;
                const insert = (cells: string[]) => [...cells.slice(0, col + 1), ...Array<string>(where.count).fill(''), ...cells.slice(col + 1)];
                expect(is).toEqual({ header: insert(was.header), align: insert(was.align), rows: was.rows.map(insert) });
            }),
            fuzz(1500),
        );
    });

    it('add rows: puts empty rows below the cursor and keeps the rest', () => {
        fc.assert(
            fc.property(table, at, (t, where) => {
                const row = where.line % t.count;
                const was = render(t.lines)!;
                const edit = addRows(t.lines, t.start + row, where.count)!;
                const lines = [...t.lines.slice(0, edit.insertAfterLine + 1), ...edit.newText.split('\n'), ...t.lines.slice(edit.insertAfterLine + 1)];
                const below = Math.max(0, row - 1);
                const empty = Array.from({ length: where.count }, () => Array<string>(t.cols).fill(''));
                expect(render(lines)).toEqual({ ...was, rows: [...was.rows.slice(0, below), ...empty, ...was.rows.slice(below)] });
            }),
            fuzz(1500),
        );
    });

    it('remove rows: takes the rows asked for, never the header or the separator', () => {
        fc.assert(
            fc.property(table, at, fc.constantFrom('current', 'above', 'below'), (t, where, command) => {
                const row = where.line % t.count;
                const cursor = t.start + row;
                const was = render(t.lines)!;
                const edit = command === 'current' ? removeCurrentRow(t.lines, cursor) : command === 'above' ? removeRowsAbove(t.lines, cursor, where.count) : removeRowsBelow(t.lines, cursor, where.count);
                const r = row - 2;
                const first = Math.max(0, r + 1);
                const gone = (i: number) => (command === 'current' ? i === r : command === 'above' ? i < r && i >= r - where.count : i >= first && i < first + where.count);
                const expected = was.rows.filter((_, i) => !gone(i));
                if (edit === null) { expect(expected).toEqual(was.rows); return; }
                expect(render(applied(t.lines, edit))).toEqual({ ...was, rows: expected });
            }),
            fuzz(2000),
        );
    });

    it('remove columns: takes the columns asked for from every row, and at least one is left', () => {
        fc.assert(
            fc.property(table, at, fc.constantFrom('current', 'left', 'right'), (t, where, command) => {
                const cursor = t.start + (where.line % t.count);
                const col = columnAt(t.lines[cursor]!, where.char);
                const was = render(t.lines)!;
                const edit = command === 'current' ? removeCurrentColumn(t.lines, cursor, where.char) : command === 'left' ? removeColumnsLeft(t.lines, cursor, where.char, where.count) : removeColumnsRight(t.lines, cursor, where.char, where.count);
                const c0 = Math.min(col, t.cols - 1);
                const gone = (c: number) => (command === 'current' ? c === c0 : command === 'left' ? c < c0 && c >= c0 - where.count : c > c0 && c <= c0 + where.count);
                const header = without(was.header, gone);
                if (edit === null) { expect(header.length === 0 || header.length === t.cols).toBe(true); return; }
                expect(render(applied(t.lines, edit))).toEqual({ header, align: without(was.align, gone), rows: was.rows.map((cells) => without(cells, gone)) });
            }),
            fuzz(2000),
        );
    });

    it('keeps the cells of a row that has more than the header', () => {
        const lines = ['| A | B |', '|---|---|', '| 1 | 2 | 3 |'];
        expect(applied(lines, formatTable(lines, 0)!).join('\n')).toContain('3');
    });

    it('generates a table of the size asked for', () => {
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 0, max: 8 }), fc.integer({ min: 1, max: 20 }), (cols, rows, width) => {
                const seen = render(generateTable(cols, rows, width).split('\n'))!;
                expect(seen.header.length).toBe(cols);
                expect(seen.rows.length).toBe(rows);
            }),
            fuzz(200),
        );
    });
});
