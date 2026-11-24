/**
 * Pure utility functions for markdown table manipulation.
 * No VS Code dependencies — safe for unit testing.
 */

/** Default minimum cell content width (characters). */
export const DEFAULT_CELL_WIDTH = 7;

// ── Parsing utilities ──────────────────────────────────────────────────────

/**
 * Check whether a line looks like a markdown table row (`| ... | ... |`).
 */
export function isTableRow(line: string): boolean {
    const trimmed = line.trim();
    return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length >= 3;
}

/**
 * Check whether a line has the form of a markdown table separator row (`|---|:--:|`). Only the
 * second row of a table is its separator: a row of dashes further down is data.
 */
export function isSeparatorRow(line: string): boolean {
    if (!isTableRow(line)) { return false; }
    const cells = parseTableRow(line);
    return cells.every(c => /^:?-+:?$/.test(c));
}

/** The positions of the pipes that divide cells: every `|` but an escaped one (`\|`). */
function findPipes(line: string): number[] {
    const pipes: number[] = [];
    for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') { i++; } else if (line[i] === '|') { pipes.push(i); }
    }
    return pipes;
}

/**
 * Split a `|`-delimited table row into cell contents (trimmed).
 * Leading and trailing `|` are stripped. An escaped pipe (`\|`) is part of its cell.
 *
 * `"| Foo | Bar |"` → `["Foo", "Bar"]`
 */
export function parseTableRow(line: string): string[] {
    const trimmed = line.trim();
    const pipes = findPipes(trimmed);
    const from = pipes[0] === 0 ? 1 : 0;
    const to = pipes.length > 0 && pipes.at(-1) === trimmed.length - 1 && trimmed.length > from ? trimmed.length - 1 : trimmed.length;
    const cells: string[] = [];
    let start = from;
    for (const pipe of [...pipes.filter(p => p >= from && p < to), to]) {
        cells.push(trimmed.slice(start, pipe).trim());
        start = pipe + 1;
    }
    return cells;
}

/**
 * Find the first and last line indices of the markdown table containing `lineIndex`.
 * Returns `null` if the line is not inside a table.
 */
export function findTableBounds(lines: string[], lineIndex: number): { startLine: number; endLine: number } | null {
    if (lineIndex < 0 || lineIndex >= lines.length) { return null; }
    if (!isTableRow(lines[lineIndex])) { return null; }

    let startLine = lineIndex;
    while (startLine > 0 && isTableRow(lines[startLine - 1])) {
        startLine--;
    }

    let endLine = lineIndex;
    while (endLine < lines.length - 1 && isTableRow(lines[endLine + 1])) {
        endLine++;
    }

    return { startLine, endLine };
}

/**
 * Determine which column (0-based) the cursor is in on a table row.
 * Counts unescaped `|` characters before `charIndex` to determine column position.
 */
export function findCursorColumn(line: string, charIndex: number): number {
    const pipes = findPipes(line).filter(position => position < charIndex).length;
    // First | is the leading pipe, so column = pipes - 1 (min 0)
    return Math.max(0, pipes - 1);
}

// ── Building utilities ─────────────────────────────────────────────────────

/**
 * Build a table row from cell contents and column widths.
 * Each cell is padded with spaces to match its column width.
 */
export function buildRow(cells: string[], widths: number[]): string {
    const parts = cells.map((cell, i) => {
        const w = widths[i] ?? DEFAULT_CELL_WIDTH;
        return ' ' + cell.padEnd(w) + ' ';
    });
    return '|' + parts.join('|') + '|';
}

/**
 * Build a separator row from column widths, and the alignment of each column where it has one
 * (the colons at the ends of its separator cell: `:---`, `---:` or `:---:`).
 */
export function buildSeparator(widths: number[], alignments: string[] = []): string {
    const parts = widths.map((w, i) => {
        const cell = alignments[i] ?? '';
        const left = cell.startsWith(':') ? ':' : '';
        const right = cell.length > 1 && cell.endsWith(':') ? ':' : '';
        return left + '-'.repeat(w + 2 - left.length - right.length) + right;
    });
    return '|' + parts.join('|') + '|';
}

// ── Table generation ───────────────────────────────────────────────────────

/**
 * Generate a new markdown table string.
 *
 * @param cols Number of columns
 * @param rows Number of data rows (excludes header and separator)
 * @param cellWidth Content width per cell
 * @returns The full table as a string (with trailing newline)
 */
export function generateTable(cols: number, rows: number, cellWidth: number = DEFAULT_CELL_WIDTH): string {
    const widths = Array.from({ length: cols }, () => cellWidth);
    const headerCells = Array.from({ length: cols }, (_, i) => {
        const label = `Col ${i + 1}`;
        return label.length <= cellWidth ? label : label.slice(0, cellWidth);
    });

    const lines: string[] = [];
    lines.push(buildRow(headerCells, widths));
    lines.push(buildSeparator(widths));
    const emptyRow = buildRow(Array.from({ length: cols }, () => ''), widths);
    for (let r = 0; r < rows; r++) {
        lines.push(emptyRow);
    }
    return lines.join('\n');
}

// ── Add columns ────────────────────────────────────────────────────────────

export interface TableEdit {
    startLine: number;
    endLine: number;
    newText: string;
}

/**
 * Add columns after the cursor's current column in an existing table.
 *
 * @param lines All document lines
 * @param cursorLine 0-based line index of the cursor
 * @param cursorChar 0-based character index of the cursor
 * @param count Number of columns to add
 * @param cellWidth Content width for new columns
 * @returns A TableEdit replacing the table region, or null if cursor is not in a table
 */
export function addColumns(
    lines: string[],
    cursorLine: number,
    cursorChar: number,
    count: number,
    cellWidth: number = DEFAULT_CELL_WIDTH,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    const table = parseTable(lines, bounds);
    const colIndex = Math.min(findCursorColumn(lines[cursorLine], cursorChar), table.colCount - 1);
    const insertion = (' ' + ''.padEnd(cellWidth) + ' |').repeat(count);
    const sepInsertion = ('-'.repeat(cellWidth + 2) + '|').repeat(count);

    const newLines: string[] = [];
    for (let i = bounds.startLine; i <= bounds.endLine; i++) {
        const isSep = i === table.separatorLine;
        // A row may have fewer cells than the header: give it the ones it lacks
        const missing = table.colCount - parseTableRow(lines[i]).length;
        const line = lines[i].trimEnd() + (isSep ? '---|' : '  |').repeat(Math.max(0, missing));
        const insertPos = findPipes(line)[colIndex + 1] + 1;
        newLines.push(line.slice(0, insertPos) + (isSep ? sepInsertion : insertion) + line.slice(insertPos));
    }

    return { startLine: bounds.startLine, endLine: bounds.endLine, newText: newLines.join('\n') };
}

// ── Add rows ───────────────────────────────────────────────────────────────

export interface RowInsert {
    insertAfterLine: number;
    newText: string;
}

/**
 * Add rows after the cursor's current row in an existing table.
 *
 * @param lines All document lines
 * @param cursorLine 0-based line index of the cursor
 * @param count Number of rows to add
 * @returns A RowInsert with line to insert after and the new text, or null if cursor is not in a table
 */
export function addRows(
    lines: string[],
    cursorLine: number,
    count: number,
): RowInsert | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    // Use header row (first row) to determine column widths
    const headerLine = lines[bounds.startLine];
    const headerCells = parseTableRow(headerLine);
    const colCount = headerCells.length;

    // Measure widths from header row cells (content between pipes, minus the space padding)
    const widths = measureColumnWidths(lines[bounds.startLine]);

    // Preserve original left indentation
    const indent = getIndent(lines[bounds.startLine]);

    const emptyRow = indent + buildRow(Array.from({ length: colCount }, () => ''), widths);
    const newRows: string[] = [];
    for (let r = 0; r < count; r++) {
        newRows.push(emptyRow);
    }

    // If cursor is on the header or separator row, insert after the separator
    let insertLine = cursorLine;
    const separatorLine = findSeparatorLine(lines, bounds);
    if (cursorLine <= separatorLine) {
        insertLine = separatorLine;
    }

    return { insertAfterLine: insertLine, newText: newRows.join('\n') };
}

// ── Format table ───────────────────────────────────────────────────────────

/**
 * Reformat an entire table to uniform column widths.
 * Each column width = max(longest cell content, defaultMinWidth).
 *
 * @param lines All document lines
 * @param lineIndex Any line inside the table
 * @param minWidth Minimum cell content width
 * @returns A TableEdit replacing the table region, or null if not in a table
 */
export function formatTable(
    lines: string[],
    lineIndex: number,
    minWidth: number = DEFAULT_CELL_WIDTH,
): TableEdit | null {
    const bounds = findTableBounds(lines, lineIndex);
    if (!bounds) { return null; }

    return rebuildTable(lines, bounds, parseTable(lines, bounds), minWidth);
}

// ── Remove current row ─────────────────────────────────────────────────────

/**
 * Remove the row at the cursor position.
 * Refuses to remove the header row or separator row.
 *
 * @returns A TableEdit replacing the table region, or null if not in a table / on header or separator
 */
export function removeCurrentRow(
    lines: string[],
    cursorLine: number,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    // Refuse to remove header or separator
    if (cursorLine === bounds.startLine || cursorLine === findSeparatorLine(lines, bounds)) { return null; }

    const newLines: string[] = [];
    for (let i = bounds.startLine; i <= bounds.endLine; i++) {
        if (i !== cursorLine) {
            newLines.push(lines[i]);
        }
    }

    return { startLine: bounds.startLine, endLine: bounds.endLine, newText: newLines.join('\n') };
}

// ── Remove current column ──────────────────────────────────────────────────

/**
 * Remove the column at the cursor position.
 * Refuses if the table has only one column.
 *
 * @returns A TableEdit replacing the table region, or null if not in a table / single column
 */
export function removeCurrentColumn(
    lines: string[],
    cursorLine: number,
    cursorChar: number,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    const { colCount } = parseTable(lines, bounds);
    if (colCount <= 1) { return null; }
    // A cursor after the last pipe is in the last column
    const colIndex = Math.min(findCursorColumn(lines[cursorLine], cursorChar), colCount - 1);

    return rebuildTableWithoutColumns(lines, bounds, [colIndex]);
}

// ── Remove rows above ──────────────────────────────────────────────────────

/**
 * Remove up to `count` data rows above the cursor row.
 * Never removes the header or separator. Clamps to available rows.
 *
 * @returns A TableEdit, or null if not in a table or no removable rows above
 */
export function removeRowsAbove(
    lines: string[],
    cursorLine: number,
    count: number,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    const firstDataRow = getFirstDataRow(lines, bounds);
    if (firstDataRow === -1 || cursorLine <= firstDataRow) { return null; }

    // Removable rows: data rows strictly above the cursor
    const maxRemovable = cursorLine - firstDataRow;
    const toRemove = Math.min(count, maxRemovable);
    if (toRemove <= 0) { return null; }

    // Remove `toRemove` rows immediately above the cursor
    const removeStart = cursorLine - toRemove;
    const removeSet = new Set<number>();
    for (let i = removeStart; i < cursorLine; i++) {
        removeSet.add(i);
    }

    const newLines: string[] = [];
    for (let i = bounds.startLine; i <= bounds.endLine; i++) {
        if (!removeSet.has(i)) {
            newLines.push(lines[i]);
        }
    }

    return { startLine: bounds.startLine, endLine: bounds.endLine, newText: newLines.join('\n') };
}

// ── Remove rows below ──────────────────────────────────────────────────────

/**
 * Remove up to `count` rows below the cursor row.
 * Clamps to available rows.
 *
 * @returns A TableEdit, or null if not in a table or no rows below
 */
export function removeRowsBelow(
    lines: string[],
    cursorLine: number,
    count: number,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    // From the header or the separator, the rows below are the data rows
    const firstDataRow = getFirstDataRow(lines, bounds);
    if (firstDataRow === -1) { return null; }
    const removeStart = Math.max(cursorLine + 1, firstDataRow);

    const maxRemovable = bounds.endLine - removeStart + 1;
    const toRemove = Math.min(count, maxRemovable);
    if (toRemove <= 0) { return null; }

    const removeEnd = removeStart + toRemove - 1;
    const removeSet = new Set<number>();
    for (let i = removeStart; i <= removeEnd; i++) {
        removeSet.add(i);
    }

    const newLines: string[] = [];
    for (let i = bounds.startLine; i <= bounds.endLine; i++) {
        if (!removeSet.has(i)) {
            newLines.push(lines[i]);
        }
    }

    return { startLine: bounds.startLine, endLine: bounds.endLine, newText: newLines.join('\n') };
}

// ── Remove columns right ───────────────────────────────────────────────────

/**
 * Remove up to `count` columns to the right of the cursor column.
 * Clamps to available columns. Refuses if it would remove all columns.
 *
 * @returns A TableEdit, or null if not in a table or no columns to the right
 */
export function removeColumnsRight(
    lines: string[],
    cursorLine: number,
    cursorChar: number,
    count: number,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    const { colCount } = parseTable(lines, bounds);
    const colIndex = Math.min(findCursorColumn(lines[cursorLine], cursorChar), colCount - 1);

    const maxRemovable = colCount - colIndex - 1;
    if (maxRemovable <= 0) { return null; }
    const toRemove = Math.min(count, maxRemovable);

    const colsToRemove: number[] = [];
    for (let c = colIndex + 1; c <= colIndex + toRemove; c++) {
        colsToRemove.push(c);
    }

    return rebuildTableWithoutColumns(lines, bounds, colsToRemove);
}

// ── Remove columns left ────────────────────────────────────────────────────

/**
 * Remove up to `count` columns to the left of the cursor column.
 * Clamps to available columns. Refuses if it would remove all columns.
 * Preserves the original left indentation of the table.
 *
 * @returns A TableEdit, or null if not in a table or no columns to the left
 */
export function removeColumnsLeft(
    lines: string[],
    cursorLine: number,
    cursorChar: number,
    count: number,
): TableEdit | null {
    const bounds = findTableBounds(lines, cursorLine);
    if (!bounds) { return null; }

    const { colCount } = parseTable(lines, bounds);
    const colIndex = Math.min(findCursorColumn(lines[cursorLine], cursorChar), colCount - 1);
    if (colIndex <= 0) { return null; }

    const toRemove = Math.min(count, colIndex);

    const colsToRemove: number[] = [];
    for (let c = colIndex - toRemove; c < colIndex; c++) {
        colsToRemove.push(c);
    }

    return rebuildTableWithoutColumns(lines, bounds, colsToRemove);
}

// ── Internal helpers ───────────────────────────────────────────────────────

interface TableBounds { startLine: number; endLine: number }

interface ParsedTable {
    /** The line of the separator, or -1. */
    separatorLine: number;
    /** The separator's cells: the alignment of each column. */
    alignments: string[];
    /** The cells of every row but the separator. */
    rows: string[][];
    /** The most cells any row has. A row may have more than the header. */
    colCount: number;
}

/** The line of the separator, which can only be a table's second, or -1. */
function findSeparatorLine(lines: string[], bounds: TableBounds): number {
    const line = bounds.startLine + 1;
    return line <= bounds.endLine && isSeparatorRow(lines[line]) ? line : -1;
}

function parseTable(lines: string[], bounds: TableBounds): ParsedTable {
    const separatorLine = findSeparatorLine(lines, bounds);
    const rows: string[][] = [];
    for (let i = bounds.startLine; i <= bounds.endLine; i++) {
        if (i !== separatorLine) { rows.push(parseTableRow(lines[i])); }
    }
    return {
        separatorLine,
        alignments: separatorLine === -1 ? [] : parseTableRow(lines[separatorLine]),
        rows,
        colCount: Math.max(...rows.map(r => r.length)),
    };
}

/** The table written again with even column widths. Keeps the indentation and the alignments. */
function rebuildTable(lines: string[], bounds: TableBounds, table: ParsedTable, minWidth: number): TableEdit {
    const indent = getIndent(lines[bounds.startLine]);
    const cells = table.rows.map(row => Array.from({ length: table.colCount }, (_, c) => row[c] ?? ''));
    const widths = Array.from({ length: table.colCount }, (_, c) => Math.max(minWidth, ...cells.map(row => row[c].length)));
    const newLines = cells.map(row => indent + buildRow(row, widths));
    if (table.separatorLine !== -1) {
        newLines.splice(1, 0, indent + buildSeparator(widths, table.alignments));
    }
    return { startLine: bounds.startLine, endLine: bounds.endLine, newText: newLines.join('\n') };
}

/**
 * Get the first data row index (after header and separator).
 */
function getFirstDataRow(lines: string[], bounds: TableBounds): number {
    const row = Math.max(bounds.startLine, findSeparatorLine(lines, bounds)) + 1;
    return row <= bounds.endLine ? row : -1;
}

/**
 * Rebuild a table with specified columns removed.
 */
function rebuildTableWithoutColumns(lines: string[], bounds: TableBounds, colsToRemove: number[]): TableEdit {
    const table = parseTable(lines, bounds);
    const keep = (cells: string[]) => cells.filter((_, c) => !colsToRemove.includes(c));
    return rebuildTable(lines, bounds, {
        ...table,
        alignments: keep(table.alignments),
        rows: table.rows.map(keep),
        colCount: table.colCount - colsToRemove.length,
    }, DEFAULT_CELL_WIDTH);
}

/**
 * Extract leading whitespace from a line.
 */
function getIndent(line: string): string {
    const match = line.match(/^(\s*)/);
    return match ? match[1] : '';
}

/**
 * Measure column content widths from a single table row.
 * Splits the row and measures each cell's content length,
 * applying DEFAULT_CELL_WIDTH as minimum.
 */
function measureColumnWidths(line: string): number[] {
    const cells = parseTableRow(line);
    return cells.map(c => Math.max(c.length, DEFAULT_CELL_WIDTH));
}
