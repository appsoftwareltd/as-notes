import { describe, expect, it } from 'vitest';
import {
    AGENT_INSTRUCTIONS_SETTING,
    FORMAT_DOCUMENT_PATH,
    SECTION_END,
    buildAgentsSection,
    buildClaudeSection,
    buildFormatDocument,
    describeProblem,
    importsAgentsMd,
    planClaudeFile,
    planSection,
    sectionBegin,
} from '../AgentInstructions.js';

const SECTION = buildAgentsSection();

function applied(existing: string | null, section: string | null): string | null {
    const plan = planSection(existing, section);
    if (plan.kind === 'write') { return plan.text; }
    if (plan.kind === 'delete') { return null; }
    if (plan.kind === 'unchanged') { return existing; }
    throw new Error('the section is damaged');
}

describe('the AS Notes section of AGENTS.md', () => {
    it('opens with a comment that names the setting which turns it off, and where it applies', () => {
        const begin = sectionBegin();
        expect(begin.startsWith('<!-- BEGIN AS NOTES')).toBe(true);
        expect(begin.endsWith('-->')).toBe(true);
        expect(begin).toContain(`"${AGENT_INSTRUCTIONS_SETTING}"`);
        expect(begin).toContain('false');
        // Whoever reads the file can find out what wrote it
        expect(begin).toContain('The AS Notes extension for VS Code (https://www.asnotes.io, https://marketplace.visualstudio.com/items?itemName=appsoftwareltd.as-notes) manages it');
        expect(begin).toMatch(/this workspace/);
        expect(begin).toMatch(/every workspace/);
        expect(begin.includes('\n')).toBe(false);
    });

    it('is short, and points at the detailed document in .asnotes', () => {
        expect(SECTION.split('\n').length).toBeLessThanOrEqual(30);
        expect(SECTION).toContain(FORMAT_DOCUMENT_PATH);
        expect(FORMAT_DOCUMENT_PATH).toBe('.asnotes/as-notes-format.md');
        expect(SECTION.startsWith(sectionBegin())).toBe(true);
        expect(SECTION.endsWith(SECTION_END)).toBe(true);
    });

    it('is the whole file when there was none', () => {
        expect(planSection(null, SECTION)).toEqual({ kind: 'write', text: SECTION + '\n' });
        expect(planSection('', SECTION)).toEqual({ kind: 'write', text: SECTION + '\n' });
    });

    it('goes below what a person wrote, after one blank line', () => {
        expect(applied('# House rules\n\nBe kind.\n', SECTION)).toBe(`# House rules\n\nBe kind.\n\n${SECTION}\n`);
        expect(applied('Be kind.', SECTION)).toBe(`Be kind.\n\n${SECTION}\n`);
        expect(applied('Be kind.\n\n', SECTION)).toBe(`Be kind.\n\n${SECTION}\n`);
    });

    it('is left alone when it is already as it should be', () => {
        const file = `Above.\n\n${SECTION}\n\nBelow.\n`;
        expect(planSection(file, SECTION)).toEqual({ kind: 'unchanged' });
    });

    it('is replaced in place when its text is out of date, also when the opening comment was worded differently', () => {
        const old = '<!-- BEGIN AS NOTES - an earlier wording of this comment -->\nOld text.\n<!-- END AS NOTES -->';
        expect(applied(`Above.\n\n${old}\n\nBelow.\n`, SECTION)).toBe(`Above.\n\n${SECTION}\n\nBelow.\n`);
    });

    it('keeps the line endings of a file written with CRLF', () => {
        const merged = applied('Above.\r\n', SECTION)!;
        expect(merged).toBe(`Above.\r\n\r\n${SECTION.replace(/\n/g, '\r\n')}\r\n`);
        expect(planSection(merged, SECTION)).toEqual({ kind: 'unchanged' });
    });

    it('becomes one section when the file holds two, as after a merge in git', () => {
        const twice = `Above.\n\n${SECTION}\n\nMiddle.\n\n${SECTION}\n`;
        expect(applied(twice, SECTION)).toBe(`Above.\n\n${SECTION}\n\nMiddle.\n`);
    });

    it('is not touched when its markers are damaged, so no text between them can be lost', () => {
        const noEnd = `Above.\n\n${sectionBegin()}\nHalf a section.\n\nMy own notes.\n`;
        const endFirst = `${SECTION_END}\nMy own notes.\n${sectionBegin()}\n`;
        const beginTwice = `${sectionBegin()}\nMy own notes.\n${SECTION}\n`;
        const unclosedComment = `<!-- BEGIN AS NOTES and the comment never closes\nMy own notes.\n${SECTION_END}\n`;
        for (const file of [noEnd, endFirst, beginTwice, unclosedComment]) {
            expect(planSection(file, SECTION)).toEqual({ kind: 'damaged' });
            expect(planSection(file, null)).toEqual({ kind: 'damaged' });
        }
    });

    it('can be taken out again, leaving the file as it was', () => {
        expect(applied(`# House rules\n\nBe kind.\n\n${SECTION}\n`, null)).toBe('# House rules\n\nBe kind.\n');
        expect(applied(`Above.\n\n${SECTION}\n\nBelow.\n`, null)).toBe('Above.\n\nBelow.\n');
        expect(applied(`${SECTION}\n\nBelow.\n`, null)).toBe('Below.\n');
    });

    it('takes the file with it when the file held nothing else', () => {
        expect(planSection(`${SECTION}\n`, null)).toEqual({ kind: 'delete' });
        expect(planSection(`\n${SECTION}\n\n`, null)).toEqual({ kind: 'delete' });
    });

    it('has nothing to take out of a file without one, or of no file', () => {
        expect(planSection('Be kind.\n', null)).toEqual({ kind: 'unchanged' });
        expect(planSection(null, null)).toEqual({ kind: 'unchanged' });
    });
});

describe('the AS Notes section of CLAUDE.md', () => {
    const CLAUDE = buildClaudeSection();

    it('holds the import of AGENTS.md on a line of its own', () => {
        expect(CLAUDE.split('\n')).toContain('@AGENTS.md');
        expect(CLAUDE.startsWith(sectionBegin())).toBe(true);
        expect(CLAUDE.endsWith(SECTION_END)).toBe(true);
    });

    it('is written when the file does not import AGENTS.md', () => {
        expect(planClaudeFile(null)).toEqual({ kind: 'write', text: CLAUDE + '\n' });
        expect(planClaudeFile('Be kind.\n')).toEqual({ kind: 'write', text: `Be kind.\n\n${CLAUDE}\n` });
    });

    it('is not written when the person already imports AGENTS.md', () => {
        expect(planClaudeFile('@AGENTS.md\n')).toEqual({ kind: 'unchanged' });
        expect(planClaudeFile('# Rules\n\nRead @./AGENTS.md first.\n')).toEqual({ kind: 'unchanged' });
    });

    it('is taken out when the person adds an import of their own beside it', () => {
        expect(planClaudeFile(`@AGENTS.md\n\n${CLAUDE}\n`)).toEqual({ kind: 'write', text: '@AGENTS.md\n' });
    });
});

describe('importsAgentsMd', () => {
    it('finds an import anywhere in the text', () => {
        expect(importsAgentsMd('@AGENTS.md')).toBe(true);
        expect(importsAgentsMd('See @AGENTS.md for the rules.')).toBe(true);
        expect(importsAgentsMd('See @./AGENTS.md.')).toBe(true);
    });

    it('does not take a mention for an import', () => {
        expect(importsAgentsMd('The rules are in AGENTS.md.')).toBe(false);
        expect(importsAgentsMd('Write to someone@AGENTS.md')).toBe(false);
        expect(importsAgentsMd('@docs/AGENTS.md')).toBe(false);
        expect(importsAgentsMd('@AGENTS.md.bak')).toBe(false);
    });

    it('does not read an import inside code, which Claude Code does not follow', () => {
        expect(importsAgentsMd('Type `@AGENTS.md` to import it.')).toBe(false);
        expect(importsAgentsMd('```\n@AGENTS.md\n```\n')).toBe(false);
    });
});

describe('the detailed document', () => {
    it('says it is rewritten, then gives the text it was handed', () => {
        const document = buildFormatDocument('# AS Notes Format\n\nBody.\n');
        const [first, ...rest] = document.split('\n');
        expect(first.startsWith('<!--')).toBe(true);
        expect(first.endsWith('-->')).toBe(true);
        expect(first).toMatch(/rewritten/);
        expect(rest.join('\n')).toBe('\n# AS Notes Format\n\nBody.\n');
    });
});

describe('what a person is told when a file could not be written', () => {
    it('says what is wrong and what to do, in plain words, for each case that needs them', () => {
        const damaged = describeProblem('AGENTS.md', 'damaged')!;
        expect(damaged).toContain('AGENTS.md');
        expect(damaged).toContain('BEGIN AS NOTES');
        expect(damaged).toContain('END AS NOTES');
        expect(damaged).toMatch(/reload the window/i);

        const outside = describeProblem('CLAUDE.md', 'outside')!;
        expect(outside).toContain('CLAUDE.md');
        expect(outside).toMatch(/link/);
        expect(outside).toContain(`"${AGENT_INSTRUCTIONS_SETTING}"`);

        const notText = describeProblem('AGENTS.md', 'not-text')!;
        expect(notText).toMatch(/UTF-8/);
    });

    it('says nothing about a file that is fine, or that the next load will catch up on', () => {
        for (const outcome of ['created', 'updated', 'unchanged', 'removed', 'unsaved', 'changed', 'same-file'] as const) {
            expect(describeProblem('AGENTS.md', outcome)).toBeNull();
        }
    });
});
