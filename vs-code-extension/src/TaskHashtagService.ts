import * as vscode from 'vscode';

/** YYYY-MM-DD pattern for date validation */
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A task line: indent, `-` or `*`, the checkbox, then whitespace or the end of the line.
 * The same shape `IndexService` reads as a task.
 */
const TASK_LINE_RE = /^(\s*[-*]\s+\[[ xX]\])(?:\s+|$)/;

/**
 * One task tag at the start of the text: `#P1` to `#P3`, `#W`, `#D-YYYY-MM-DD` or
 * `#C-YYYY-MM-DD`, as a whole token. The same rule as `IndexService.parseTaskMeta`, which
 * decides what the Tasks view shows: the two must agree, or a command would change text the
 * index does not read as a tag (`doc#P2`, `#P1234`), or miss a tag it does.
 */
const LEADING_TAG_RE = /^(#P[123]|#W|#D-\d{4}-\d{2}-\d{2}|#C-\d{4}-\d{2}-\d{2})(?:\s+|$)/;

/** The kind of a task tag: tags of one kind replace each other. Undefined for any other tag. */
function tagKind(tag: string): 'priority' | 'waiting' | 'due' | 'completion' | undefined {
    if (/^#P[123]$/.test(tag)) { return 'priority'; }
    if (tag === '#W') { return 'waiting'; }
    if (/^#D-/.test(tag)) { return 'due'; }
    if (/^#C-/.test(tag)) { return 'completion'; }
    return undefined;
}

export interface TaggedTaskLine {
    /** The line after the tag was applied. */
    line: string;
    /** Where the task's own text starts in `line`, after the checkbox and the tags. */
    textStart: number;
    /** Where it started in the line as it was. */
    oldTextStart: number;
}

/**
 * Apply a task tag to a task line, or return undefined for a line that is not a task.
 *
 * Only the block of tags right after the checkbox is read or changed. The rest of the line
 * is the task's text and stays as it is, also where it looks like a tag.
 *
 * - A priority (`#P1` to `#P3`): the same priority again is **removed**, another **replaces** it.
 * - `#W`: **removed** when it is there, added when it is not.
 * - `#D-YYYY-MM-DD`, `#C-YYYY-MM-DD`: **replaces** a date of the same kind, or is added.
 * - Any other tag is added after the block.
 *
 * The checkbox, the tags and the text end up one space apart.
 */
export function applyTagToTaskLine(lineText: string, tag: string): TaggedTaskLine | undefined {
    const task = TASK_LINE_RE.exec(lineText);
    if (!task) { return undefined; }
    const checkbox = task[1];

    let rest = lineText.slice(task[0].length);
    const tags: string[] = [];
    let found: RegExpExecArray | null;
    while ((found = LEADING_TAG_RE.exec(rest)) !== null) {
        tags.push(found[1]);
        rest = rest.slice(found[0].length);
    }
    const oldTextStart = lineText.length - rest.length;

    const kind = tagKind(tag);
    const first = kind ? tags.findIndex(t => tagKind(t) === kind) : -1;
    // The index reads the first tag of a kind: that one decides whether this is a removal.
    const remove = first !== -1 && (kind === 'priority' || kind === 'waiting') && tags[first] === tag;
    const kept = kind ? tags.filter(t => tagKind(t) !== kind) : tags;
    if (!remove) {
        // In place of the tag it replaces, else at the end of the block.
        const keptBefore = first === -1 ? kept.length : tags.slice(0, first).filter(t => tagKind(t) !== kind).length;
        kept.splice(keptBefore, 0, tag);
    }

    const head = [checkbox, ...kept].join(' ');
    const line = rest ? `${head} ${rest}` : head;
    return { line, textStart: rest ? head.length + 1 : head.length, oldTextStart };
}

/**
 * Apply `tag` to each cursor's task line (see `applyTagToTaskLine`).
 * If the line is not a task line, inserts `tag + ' '` at the cursor position instead.
 *
 * The cursor is restored to its original position in the task's text; if it was in the
 * checkbox or the tags it is moved to the end of the line instead.
 */
export async function insertTagAtTaskStart(editor: vscode.TextEditor, tag: string): Promise<void> {
    const ops = editor.selections.map(sel => {
        const lineText = editor.document.lineAt(sel.active.line).text;
        return { line: sel.active.line, origCol: sel.active.character, lineText, tagged: applyTagToTaskLine(lineText, tag) };
    });

    await editor.edit((editBuilder) => {
        for (const op of ops) {
            if (op.tagged) {
                editBuilder.replace(editor.document.lineAt(op.line).range, op.tagged.line);
            } else {
                editBuilder.insert(new vscode.Position(op.line, op.origCol), tag + ' ');
            }
        }
    });

    editor.selections = ops.map((op) => {
        let col: number;
        if (!op.tagged) {
            col = op.origCol + tag.length + 1;
        } else if (op.origCol < op.tagged.oldTextStart) {
            col = op.tagged.line.length;
        } else {
            col = Math.min(op.tagged.textStart + (op.origCol - op.tagged.oldTextStart), op.tagged.line.length);
        }
        const pos = new vscode.Position(op.line, col);
        return new vscode.Selection(pos, pos);
    });
}

/**
 * Open an input box for a task due date. Pre-filled with today's date in YYYY-MM-DD format.
 * On confirm, inserts `#D-YYYY-MM-DD` at every active cursor position.
 */
export async function insertTaskDueDate(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }

    const today = new Date();
    const prefill = formatInputDate(today);

    const input = await vscode.window.showInputBox({
        title: 'Insert Task Due Date',
        prompt: 'Enter a due date (YYYY-MM-DD)',
        value: prefill,
        valueSelection: [0, prefill.length],
        validateInput: (value) => {
            if (!DATE_PATTERN.test(value)) {
                return 'Please enter a date in YYYY-MM-DD format';
            }
            const parsed = parseInputDate(value);
            if (!parsed) {
                return 'Invalid date';
            }
            return undefined;
        },
    });

    if (!input) { return; } // Cancelled

    const date = parseInputDate(input);
    if (!date) { return; }

    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const tag = `#D-${y}-${m}-${d}`;

    await insertTagAtTaskStart(editor, tag);
}

/**
 * Open an input box for a task completion date. Pre-filled with today's date in YYYY-MM-DD format.
 * On confirm, inserts `#C-YYYY-MM-DD` at every active cursor position using `insertTagAtTaskStart`.
 */
export async function insertTaskCompletionDate(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }

    const today = new Date();
    const prefill = formatInputDate(today);

    const input = await vscode.window.showInputBox({
        title: 'Insert Task Completion Date',
        prompt: 'Enter a completion date (YYYY-MM-DD)',
        value: prefill,
        valueSelection: [0, prefill.length],
        validateInput: (value) => {
            if (!DATE_PATTERN.test(value)) {
                return 'Please enter a date in YYYY-MM-DD format';
            }
            const parsed = parseInputDate(value);
            if (!parsed) {
                return 'Invalid date';
            }
            return undefined;
        },
    });

    if (!input) { return; } // Cancelled

    const date = parseInputDate(input);
    if (!date) { return; }

    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const tag = `#C-${y}-${m}-${d}`;

    await insertTagAtTaskStart(editor, tag);
}

/** Format a Date as `YYYY-MM-DD` for the input box pre-fill. */
export function formatInputDate(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/** Parse a `YYYY-MM-DD` string into a Date, or undefined if invalid. */
export function parseInputDate(value: string): Date | undefined {
    const [yStr, mStr, dStr] = value.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    if (isNaN(y) || isNaN(m) || isNaN(d)) { return undefined; }
    const date = new Date(y, m - 1, d);
    // Verify the date didn't overflow (e.g. Feb 30 → Mar 2)
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
        return undefined;
    }
    return date;
}
