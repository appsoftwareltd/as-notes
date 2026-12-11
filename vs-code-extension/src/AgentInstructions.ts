/**
 * The text AS Notes writes for coding agents, and how it is fitted into files a person owns.
 *
 * A notes folder is the kind of folder a person points an agent at (Claude Code, Codex, an
 * editor's chat). An agent that has never met AS Notes renames a note and leaves every link to
 * it dangling, or rewrites an encrypted note. So a workspace carries three files:
 *
 * - `AGENTS.md` at the notes root: the person's file, in which AS Notes owns one short
 *   **section**, between a `BEGIN AS NOTES` comment and an `END AS NOTES` comment.
 * - `CLAUDE.md` beside it: Claude Code reads that name and not `AGENTS.md`, so AS Notes owns a
 *   section there too, holding an import of `AGENTS.md` and nothing else.
 * - `.asnotes/as-notes-format.md`: the detailed document the section points at. AS Notes owns
 *   the whole file.
 *
 * Everything here takes and returns text: no file system and no VS Code API.
 * `AgentInstructionsService` reads and writes the files.
 */

export const AGENTS_MD_FILE = 'AGENTS.md';
export const CLAUDE_MD_FILE = 'CLAUDE.md';

/** The detailed document's file name, inside `.asnotes/`. */
export const FORMAT_DOCUMENT_FILE = 'as-notes-format.md';
/** The detailed document's path from the notes root, as the section gives it to an agent. */
export const FORMAT_DOCUMENT_PATH = `.asnotes/${FORMAT_DOCUMENT_FILE}`;
/** Where the same text is published. */
export const FORMAT_DOCUMENT_URL = 'https://docs.asnotes.io/as-notes-format.html';

/** The setting that turns the writing off: `false` for a workspace, or for all of them. */
export const AGENT_INSTRUCTIONS_SETTING = 'as-notes.agentInstructions';

/** The version of the AS Notes Format the section and the document describe. */
export const FORMAT_VERSION = 1;

/**
 * A section is found by the start of its opening comment, so that a later release can reword
 * the rest of the comment and still find the section an earlier one wrote.
 */
const BEGIN_PREFIX = '<!-- BEGIN AS NOTES';
const COMMENT_CLOSE = '-->';
export const SECTION_END = '<!-- END AS NOTES -->';

/** Where a reader of the comment finds AS Notes: its site and its page on the VS Code Marketplace. */
export const AS_NOTES_URL = 'https://www.asnotes.io';
export const MARKETPLACE_URL = 'https://marketplace.visualstudio.com/items?itemName=appsoftwareltd.as-notes';

/** The comment a section opens with: one line that says whose it is and how to turn it off. */
export function sectionBegin(): string {
    return `${BEGIN_PREFIX} - DO NOT EDIT THIS SECTION. The AS Notes extension for VS Code (${AS_NOTES_URL}, ${MARKETPLACE_URL}) manages it and writes it again `
        + 'when the workspace loads; put your own text above or below it. To stop AS Notes writing it, set '
        + `"${AGENT_INSTRUCTIONS_SETTING}" to false in VS Code's settings, for this workspace or for every workspace. ${COMMENT_CLOSE}`;
}

/** The section of `AGENTS.md`: the rules that hold for any edit, and the pointer to the rest. */
export function buildAgentsSection(): string {
    return [
        sectionBegin(),
        '## AS Notes',
        '',
        `This folder is an AS Notes workspace (AS Notes Format, version ${FORMAT_VERSION}): markdown notes that a person edits in VS Code, linked by \`[[wikilinks]]\`.`,
        '',
        `**Read \`${FORMAT_DOCUMENT_PATH}\` before you create, rename, move or delete a note, or write a wikilink, a task, front matter or a kanban card.** `
        + 'It gives the rules for each. These hold for every edit:',
        '',
        '- **A wikilink finds a note by its file name.** `[[Page Name]]` is the file `Page Name.md`, in whichever folder it is. '
        + 'When you rename a note, change every `[[link]]` to it in the same edit.',
        '- **Link notes with `[[Page Name]]`**: the note\'s whole name, with no `.md`, no folder path and no `|label`.',
        '- **Keep each line\'s indentation and list marker.** Nesting carries meaning in outlines and task lists, so run no formatter over a note.',
        '- **Leave encrypted notes and `.asnotes/` as they are.** A file ending `.enc.md` is an encrypted note, and `.asnotes/` belongs to the extension: read there, and write nothing.',
        SECTION_END,
    ].join('\n');
}

/** The section of `CLAUDE.md`: the import that makes Claude Code read `AGENTS.md`. */
export function buildClaudeSection(): string {
    return [
        sectionBegin(),
        `Claude Code reads \`${CLAUDE_MD_FILE}\` and not \`${AGENTS_MD_FILE}\`, so this section imports the \`${AGENTS_MD_FILE}\` beside it, which says how to work with the notes in this folder.`,
        '',
        `@${AGENTS_MD_FILE}`,
        SECTION_END,
    ].join('\n');
}

/** The detailed document as written into `.asnotes/`: a line saying whose it is, then the text. */
export function buildFormatDocument(body: string): string {
    const note = '<!-- Written by the AS Notes extension for VS Code, and rewritten when the workspace loads: a change made here is lost. '
        + `The same text is published at ${FORMAT_DOCUMENT_URL} ${COMMENT_CLOSE}`;
    return `${note}\n\n${body}`;
}

// ── Fitting a section into a file ──────────────────────────────────────────

/** What to do to a file so that it holds the section wanted, or none. */
export type SectionPlan =
    /** The file is already right. */
    | { kind: 'unchanged' }
    /** Write this text. */
    | { kind: 'write'; text: string }
    /** Taking the section out left nothing: delete the file. */
    | { kind: 'delete' }
    /**
     * The markers are not in pairs (an opening without an end, an end first, an opening comment
     * that never closes). Text a person wrote may sit between them, so the file is not changed.
     */
    | { kind: 'damaged' };

interface Span {
    /** Where the opening comment starts. */
    start: number;
    /** Just past the end marker. */
    end: number;
}

/** The sections in a text, in order, or null when the markers are not in pairs. */
function findSections(text: string): Span[] | null {
    const spans: Span[] = [];
    let from = 0;
    for (;;) {
        const begin = text.indexOf(BEGIN_PREFIX, from);
        const end = text.indexOf(SECTION_END, from);
        if (begin === -1 && end === -1) { return spans; }
        // An end marker with no opening before it.
        if (begin === -1 || (end !== -1 && end < begin)) { return null; }

        const closes = text.indexOf(COMMENT_CLOSE, begin + BEGIN_PREFIX.length);
        const sectionEnd = text.indexOf(SECTION_END, begin + BEGIN_PREFIX.length);
        const nextBegin = text.indexOf(BEGIN_PREFIX, begin + BEGIN_PREFIX.length);
        // No end, an opening comment still open at the end marker, or a second opening first.
        if (sectionEnd === -1 || closes === -1 || closes > sectionEnd) { return null; }
        if (nextBegin !== -1 && nextBegin < sectionEnd) { return null; }

        spans.push({ start: begin, end: sectionEnd + SECTION_END.length });
        from = sectionEnd + SECTION_END.length;
    }
}

function lineEndingOf(text: string): string {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

function isBlank(text: string): boolean {
    return text.trim() === '';
}

/**
 * A text without the section at `span`, the line ending after it and the blank line before
 * it: what a file the section was appended to looked like before.
 */
function withoutSpan(text: string, span: Span, eol: string): string {
    let before = text.slice(0, span.start);
    let after = text.slice(span.end);
    if (after.startsWith(eol)) { after = after.slice(eol.length); }
    if (isBlank(before)) {
        // The section led the file: what follows starts the file, with no blank lines first.
        before = '';
        while (after.startsWith(eol)) { after = after.slice(eol.length); }
    } else if (before.endsWith(eol + eol)) {
        before = before.slice(0, -eol.length);
    }
    return before + after;
}

/**
 * How to make a file hold exactly one copy of `section`, or with `section` null, none.
 *
 * - No file, or an empty one: the section is the file.
 * - No section yet: it goes at the end, after one blank line. What was there is kept as it is.
 * - A section already: it is replaced where it stands. Further copies are taken out.
 * - Everything outside the sections is the person's, and is kept character for character.
 *
 * The section is written with the file's own line endings.
 */
export function planSection(existing: string | null, section: string | null): SectionPlan {
    if (existing === null || existing === '') {
        return section === null ? { kind: 'unchanged' } : { kind: 'write', text: section + '\n' };
    }

    const spans = findSections(existing);
    if (spans === null) { return { kind: 'damaged' }; }

    const eol = lineEndingOf(existing);
    let text = existing;

    // Later copies first, so that the places of the earlier ones still hold.
    const keep = section === null ? 0 : 1;
    for (const span of spans.slice(keep).reverse()) {
        text = withoutSpan(text, span, eol);
    }

    if (section !== null) {
        const own = section.replace(/\r?\n/g, eol);
        if (spans.length > 0) {
            const first = spans[0];
            text = text.slice(0, first.start) + own + text.slice(first.end);
        } else {
            const gap = text.endsWith(eol + eol) ? '' : text.endsWith(eol) ? eol : eol + eol;
            text = text + gap + own + eol;
        }
    }

    if (text === existing) { return { kind: 'unchanged' }; }
    if (section === null && isBlank(text)) { return { kind: 'delete' }; }
    return { kind: 'write', text };
}

// ── CLAUDE.md ──────────────────────────────────────────────────────────────

/** `@AGENTS.md` or `@./AGENTS.md`, as a word of its own. */
const AGENTS_IMPORT = /(?:^|[\s("'[{])@(?:\.\/)?AGENTS\.md(?![\w-]|\.\w)/m;

/**
 * Whether a text imports the `AGENTS.md` beside it, the way Claude Code reads imports: an
 * `@path` anywhere in the text, except inside a code span or a fenced code block.
 */
export function importsAgentsMd(text: string): boolean {
    const withoutCode = text
        .replace(/^([`~]{3,})[^\n]*\n[\s\S]*?^\1[`~]*[ \t]*$/gm, '')
        .replace(/`[^`\n]*`/g, '');
    return AGENTS_IMPORT.test(withoutCode);
}

/**
 * How to make `CLAUDE.md` import `AGENTS.md` once. Where the person's own text already imports
 * it, the section is not wanted, and one written earlier is taken out.
 */
export function planClaudeFile(existing: string | null): SectionPlan {
    if (existing !== null) {
        const spans = findSections(existing);
        if (spans === null) { return { kind: 'damaged' }; }
        let own = existing;
        for (const span of [...spans].reverse()) {
            own = own.slice(0, span.start) + own.slice(span.end);
        }
        if (importsAgentsMd(own)) {
            const plan = planSection(existing, null);
            // The person's import is still in the text, so there is always something left.
            return plan.kind === 'delete' ? { kind: 'unchanged' } : plan;
        }
    }
    return planSection(existing, buildClaudeSection());
}

// ── What a person is told ──────────────────────────────────────────────────

/** What happened to one file. `AgentInstructionsService` produces these. */
export type FileOutcome =
    /** The file did not exist and was written. */
    | 'created'
    /** The file was rewritten: a section added, brought up to date or taken out. */
    | 'updated'
    /** The file was already right, or there was nothing of AS Notes in it to take out. */
    | 'unchanged'
    /** The file held nothing but what AS Notes wrote, and was deleted. */
    | 'removed'
    /** The section's markers are not in pairs. The file was not written. */
    | 'damaged'
    /** An editor holds unsaved changes to the file. It was not written. */
    | 'unsaved'
    /** The file changed between the read and the write. It was not written. */
    | 'changed'
    /** The name is a symbolic link out of the notes folder, or to nothing. It was not written. */
    | 'outside'
    /** The file is not UTF-8 text, so it cannot be rewritten without changing it. Not written. */
    | 'not-text'
    /** `CLAUDE.md` and `AGENTS.md` are one file under two names. `AGENTS.md` covers it. */
    | 'same-file';

/**
 * The words for a person when a file was left as it was and will stay so until they act. Null
 * for an outcome that needs no words: the file is fine, or the next load writes it (`unsaved`,
 * `changed`).
 */
export function describeProblem(fileName: string, outcome: FileOutcome): string | null {
    switch (outcome) {
        case 'damaged':
            return `AS Notes did not change ${fileName}: the two comment lines that mark its section, BEGIN AS NOTES and END AS NOTES, `
                + 'are no longer a pair. Delete what is left of the section, then reload the window and AS Notes writes it again.';
        case 'outside':
            return `AS Notes did not write ${fileName}: it is a link to a file outside the notes folder, or to a file that is not there. `
                + `Replace the link with a file, or turn off "${AGENT_INSTRUCTIONS_SETTING}" for this workspace.`;
        case 'not-text':
            return `AS Notes did not write ${fileName}: the file is not saved as UTF-8 text. Save it with the UTF-8 encoding, then reload the window.`;
        default:
            return null;
    }
}
