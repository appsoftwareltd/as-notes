/**
 * markdown-it plugin that transforms task list items:
 *
 * 1. Converts `[ ]` / `[x]` checkbox text into `<input type="checkbox">` elements
 * 2. Transforms leading hashtags into styled badge spans
 *
 * Only transforms content within task list items (lines matching `- [ ]` or `- [x]`).
 * Tags embedded mid-sentence are left as-is, and the text of the task is escaped like any
 * other text.
 *
 * Recognised tags:
 *   #P1, #P2, #P3  → Priority 1/2/3
 *   #W              → Waiting
 *   #D-YYYY-MM-DD   → Due YYYY-MM-DD
 *   #C-YYYY-MM-DD   → Completed YYYY-MM-DD
 */

const TAG_RE = /^(#P([123])|#W|#D-(\d{4}-\d{2}-\d{2})|#C-(\d{4}-\d{2}-\d{2}))\s*/;
const TASK_CHECKBOX_RE = /^\[([ xX])\]\s*/;

function tagToHtml(fullMatch: string, p: string | undefined, d: string | undefined, c: string | undefined): string {
    if (p) {
        return `<span class="task-tag priority-${p}">Priority ${p}</span>`;
    }
    if (fullMatch.startsWith('#W')) {
        return '<span class="task-tag waiting">Waiting</span>';
    }
    if (d) {
        return `<span class="task-tag due-date">Due ${d}</span>`;
    }
    if (c) {
        return `<span class="task-tag completed-date">Completed ${c}</span>`;
    }
    return fullMatch;
}

/**
 * Split the text of a task into the HTML that replaces its checkbox and leading tags, and the
 * text after them. Null when the text does not start with a checkbox.
 *
 * Only the checkbox and the badges are HTML. The rest stays text for markdown-it to escape:
 * by this point it has decoded entities and backslash escapes, so `&lt;script&gt;` in the
 * source is `<script>` here, and writing it out as HTML would run it.
 */
function splitTask(content: string): { html: string; text: string } | null {
    // Must start with a checkbox pattern (markdown-it strips the `- ` list prefix
    // into list_item tokens, so the inline content starts with `[ ] ` or `[x] `)
    const cbMatch = content.match(TASK_CHECKBOX_RE);
    if (!cbMatch) { return null; }

    // Replace checkbox text with HTML input element
    const isChecked = cbMatch[1] !== ' ';
    const checkboxHtml = isChecked
        ? '<input type="checkbox" checked disabled> '
        : '<input type="checkbox" disabled> ';

    const parts: string[] = [checkboxHtml];
    let rest = content.slice(cbMatch[0].length);

    let m: RegExpMatchArray | null;
    while ((m = rest.match(TAG_RE)) !== null) {
        parts.push(tagToHtml(m[1], m[2], m[3], m[4]));
        // Keep the trailing space between badges (or before text)
        if (m[0].length > m[1].length) {
            parts.push(' ');
        }
        rest = rest.slice(m[0].length);
    }

    return { html: parts.join(''), text: rest };
}

export function taskTagPlugin(md: any): void {
    md.core.ruler.push('task_tag', (state: any) => {
        const tokens = state.tokens;

        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.type !== 'inline' || !token.children) { continue; }

            // Only the paragraph a list item starts with is a task: `[ ] text` in a paragraph
            // of its own is text
            if (tokens[i - 1]?.type !== 'paragraph_open' || tokens[i - 2]?.type !== 'list_item_open') { continue; }

            // Check if this inline token starts with a task checkbox
            const first = token.children[0];
            if (!first || first.type !== 'text') { continue; }
            const task = splitTask(first.content);
            if (!task) { continue; }

            // The checkbox and badges become HTML; what follows them stays a text token
            const htmlToken = new state.Token('html_inline', '', 0);
            htmlToken.content = task.html;
            first.content = task.text;
            token.children = [htmlToken, ...(task.text ? [first] : []), ...token.children.slice(1)];

            // Walk backwards to find the parent list_item_open and bullet_list_open
            // to add CSS classes
            for (let j = i - 1; j >= 0; j--) {
                if (tokens[j].type === 'list_item_open') {
                    tokens[j].attrJoin('class', 'task-list-item');
                    break;
                }
            }
            for (let j = i - 1; j >= 0; j--) {
                if (tokens[j].type === 'bullet_list_open') {
                    // Only add if not already present
                    const existing = tokens[j].attrGet('class') || '';
                    if (!existing.includes('task-list')) {
                        tokens[j].attrJoin('class', 'task-list');
                    }
                    break;
                }
            }
        }
    });
}
