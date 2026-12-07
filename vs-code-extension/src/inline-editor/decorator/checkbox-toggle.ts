import { Position, Range, Selection, WorkspaceEdit, type TextEditor, workspace } from 'vscode';
import { mapNormalizedToOriginal } from '../position-mapping';

/** Where a task item's checkbox is in the document: the offsets of its `[` and one past its `]`. */
export interface TaskCheckbox {
  start: number;
  end: number;
}

/**
 * The checkboxes of the task items among a parse's decorations, as offsets in the document.
 *
 * Only these can be toggled by a click: `[x]` and `[ ]` are also an index (`matrix[x]`), the
 * text of a link (`[x](https://example.test)`) and plain text in code, and the parser tells
 * them apart. It is the same list the editor draws as checkboxes.
 *
 * @param decorations - the decorations of the document's parse (positions in normalized text)
 * @param originalText - the document's text, for the mapping from normalized positions
 */
export function taskCheckboxes(
  decorations: readonly { startPos: number; endPos: number; type: string }[],
  originalText: string,
): TaskCheckbox[] {
  const checkboxes: TaskCheckbox[] = [];
  for (const decoration of decorations) {
    if (decoration.type === 'checkboxChecked' || decoration.type === 'checkboxUnchecked') {
      checkboxes.push({
        start: mapNormalizedToOriginal(decoration.startPos, originalText),
        end: mapNormalizedToOriginal(decoration.endPos, originalText),
      });
    }
  }
  return checkboxes;
}

/**
 * Handles checkbox toggle when the user clicks on a task item's checkbox.
 * Changes one character, the one between the brackets, and nothing else.
 *
 * @param checkboxes - the task checkboxes of the document (see `taskCheckboxes`)
 * @returns true if a checkbox was toggled, false otherwise
 */
export function handleCheckboxClick(editor: TextEditor, checkboxes: readonly TaskCheckbox[]): boolean {
  const selection = editor.selection;

  // Only handle single cursor clicks (no selection range)
  if (!selection.isEmpty) return false;

  const document = editor.document;
  const cursor = document.offsetAt(selection.active);

  // On or inside the checkbox, or right after it. Its start counts because clicking the
  // drawn checkbox lands the cursor there.
  const checkbox = checkboxes.find((c) => cursor >= c.start && cursor <= c.end);
  if (!checkbox) return false;

  const statePosition = document.positionAt(checkbox.start + 1);
  const stateRange = new Range(statePosition, statePosition.translate(0, 1));
  const currentState = document.getText(stateRange);
  if (currentState !== ' ' && currentState !== 'x' && currentState !== 'X') {
    // The document changed since it was parsed: this is no longer a checkbox.
    return false;
  }

  // Toggle the checkbox
  const edit = new WorkspaceEdit();
  edit.replace(document.uri, stateRange, currentState === ' ' ? 'x' : ' ');
  workspace.applyEdit(edit);

  // Move cursor after the checkbox to avoid re-triggering
  const afterCheckbox = document.positionAt(checkbox.end);
  const newCursorPos = new Position(afterCheckbox.line, afterCheckbox.character + 1);
  editor.selection = new Selection(newCursorPos, newCursorPos);

  return true;
}
