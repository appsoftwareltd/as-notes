import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildAgentsSection, buildClaudeSection, buildFormatDocument, sectionBegin } from '../AgentInstructions.js';
import {
    ensureAgentInstructions,
    removeAgentInstructions,
    replaceFileIfUnchanged,
    type AgentInstructionsTarget,
} from '../AgentInstructionsService.js';

const BODY = '# AS Notes Format\n\nHow the notes are written.\n';
const SECTION = buildAgentsSection();
const CLAUDE = buildClaudeSection();

let outer: string;
let root: string;
let target: AgentInstructionsTarget;

const at = (...parts: string[]) => path.join(root, ...parts);
const read = (...parts: string[]) => fs.readFileSync(at(...parts), 'utf-8');
const write = (name: string, text: string) => fs.writeFileSync(at(name), text, 'utf-8');
const names = () => fs.readdirSync(root).sort();

beforeEach(() => {
    outer = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-agent-test-'));
    root = path.join(outer, 'notes root');
    fs.mkdirSync(path.join(root, '.asnotes'), { recursive: true });
    target = { notesRoot: root, asnotesDir: path.join(root, '.asnotes'), formatBody: BODY };
});

afterEach(() => {
    fs.rmSync(outer, { recursive: true, force: true });
});

describe('ensureAgentInstructions', () => {
    it('writes the three files into a workspace that has none', () => {
        const outcome = ensureAgentInstructions(target);

        expect(outcome).toEqual({ format: 'created', agents: 'created', claude: 'created' });
        expect(read('AGENTS.md')).toBe(SECTION + '\n');
        expect(read('CLAUDE.md')).toBe(CLAUDE + '\n');
        expect(read('.asnotes', 'as-notes-format.md')).toBe(buildFormatDocument(BODY));
    });

    it('leaves no other file behind', () => {
        ensureAgentInstructions(target);
        expect(names()).toEqual(['.asnotes', 'AGENTS.md', 'CLAUDE.md']);
        expect(fs.readdirSync(at('.asnotes'))).toEqual(['as-notes-format.md']);
    });

    it('touches nothing when everything is as it should be', () => {
        ensureAgentInstructions(target);
        const past = new Date('2020-01-01T00:00:00Z');
        for (const file of [at('AGENTS.md'), at('CLAUDE.md'), at('.asnotes', 'as-notes-format.md')]) {
            fs.utimesSync(file, past, past);
        }

        const outcome = ensureAgentInstructions(target);

        expect(outcome).toEqual({ format: 'unchanged', agents: 'unchanged', claude: 'unchanged' });
        for (const file of [at('AGENTS.md'), at('CLAUDE.md'), at('.asnotes', 'as-notes-format.md')]) {
            expect(fs.statSync(file).mtime.getTime()).toBe(past.getTime());
        }
    });

    it('adds its section below what a person wrote, and keeps their text', () => {
        write('AGENTS.md', '# House rules\n\nBe kind.\n');
        write('CLAUDE.md', 'Use British spelling.\n');

        const outcome = ensureAgentInstructions(target);

        expect(outcome).toEqual({ format: 'created', agents: 'updated', claude: 'updated' });
        expect(read('AGENTS.md')).toBe(`# House rules\n\nBe kind.\n\n${SECTION}\n`);
        expect(read('CLAUDE.md')).toBe(`Use British spelling.\n\n${CLAUDE}\n`);
    });

    it('brings a section and a document from an earlier release up to date', () => {
        write('AGENTS.md', 'Mine.\n\n<!-- BEGIN AS NOTES - older wording -->\nOlder text.\n<!-- END AS NOTES -->\n');
        fs.writeFileSync(at('.asnotes', 'as-notes-format.md'), 'An older document.\n');

        const outcome = ensureAgentInstructions(target);

        expect(outcome.agents).toBe('updated');
        expect(outcome.format).toBe('updated');
        expect(read('AGENTS.md')).toBe(`Mine.\n\n${SECTION}\n`);
        expect(read('.asnotes', 'as-notes-format.md')).toBe(buildFormatDocument(BODY));
    });

    it('leaves CLAUDE.md alone when the person already imports AGENTS.md there', () => {
        write('CLAUDE.md', '@AGENTS.md\n');

        const outcome = ensureAgentInstructions(target);

        expect(outcome.claude).toBe('unchanged');
        expect(read('CLAUDE.md')).toBe('@AGENTS.md\n');
    });

    it('does not write a file whose markers are damaged, and says so', () => {
        const damaged = `Mine.\n\n${sectionBegin()}\nHalf a section, then my own notes.\n`;
        write('AGENTS.md', damaged);

        const outcome = ensureAgentInstructions(target);

        expect(outcome.agents).toBe('damaged');
        expect(read('AGENTS.md')).toBe(damaged);
        // The other two are still written.
        expect(outcome.format).toBe('created');
        expect(outcome.claude).toBe('created');
    });

    it('does not write under an editor that holds unsaved changes to the file', () => {
        write('AGENTS.md', 'Mine.\n');

        const outcome = ensureAgentInstructions({ ...target, hasUnsavedChanges: file => file === at('AGENTS.md') });

        expect(outcome.agents).toBe('unsaved');
        expect(read('AGENTS.md')).toBe('Mine.\n');
        expect(outcome.claude).toBe('created');
    });

    it('keeps the permissions of a file it rewrites', () => {
        if (process.platform === 'win32') { return; }
        write('AGENTS.md', 'Mine.\n');
        fs.chmodSync(at('AGENTS.md'), 0o640);

        ensureAgentInstructions(target);

        expect(fs.statSync(at('AGENTS.md')).mode & 0o777).toBe(0o640);
    });

    it('writes CLAUDE.md once when it is a link to AGENTS.md, since both names are one file', () => {
        if (process.platform === 'win32') { return; }
        write('AGENTS.md', 'Mine.\n');
        fs.symlinkSync('AGENTS.md', at('CLAUDE.md'));

        const outcome = ensureAgentInstructions(target);

        expect(outcome).toEqual({ format: 'created', agents: 'updated', claude: 'same-file' });
        expect(read('AGENTS.md')).toBe(`Mine.\n\n${SECTION}\n`);
        expect(fs.lstatSync(at('CLAUDE.md')).isSymbolicLink()).toBe(true);
    });

    it('writes through a link that stays inside the notes folder, and keeps the link', () => {
        if (process.platform === 'win32') { return; }
        fs.mkdirSync(at('docs'));
        fs.writeFileSync(at('docs', 'agents.md'), 'Mine.\n');
        fs.symlinkSync(path.join('docs', 'agents.md'), at('AGENTS.md'));

        const outcome = ensureAgentInstructions(target);

        expect(outcome.agents).toBe('updated');
        expect(fs.lstatSync(at('AGENTS.md')).isSymbolicLink()).toBe(true);
        expect(read('docs', 'agents.md')).toBe(`Mine.\n\n${SECTION}\n`);
    });

    it('does not write through a link that leaves the notes folder', () => {
        if (process.platform === 'win32') { return; }
        const shared = path.join(outer, 'shared-agents.md');
        fs.writeFileSync(shared, 'Rules for every project.\n');
        fs.symlinkSync(shared, at('AGENTS.md'));

        const outcome = ensureAgentInstructions(target);

        expect(outcome.agents).toBe('outside');
        expect(fs.readFileSync(shared, 'utf-8')).toBe('Rules for every project.\n');
    });

    it('does not write through a link to nothing', () => {
        if (process.platform === 'win32') { return; }
        fs.symlinkSync('missing.md', at('AGENTS.md'));

        const outcome = ensureAgentInstructions(target);

        expect(outcome.agents).toBe('outside');
        expect(fs.existsSync(at('missing.md'))).toBe(false);
    });

    it('does not rewrite a file that is not UTF-8 text, which it could only damage', () => {
        const utf16 = Buffer.from('\ufeffMine.\r\n', 'utf16le');
        fs.writeFileSync(at('AGENTS.md'), utf16);

        const outcome = ensureAgentInstructions(target);

        expect(outcome.agents).toBe('not-text');
        expect(fs.readFileSync(at('AGENTS.md')).equals(utf16)).toBe(true);
    });

    it('fails with the path when a name is taken by a folder', () => {
        fs.mkdirSync(at('AGENTS.md'));
        expect(() => ensureAgentInstructions(target)).toThrow(/AGENTS\.md/);
    });
});

describe('replaceFileIfUnchanged', () => {
    it('writes when the file still holds what was read', () => {
        write('AGENTS.md', 'Read.\n');
        expect(replaceFileIfUnchanged(at('AGENTS.md'), 'Read.\n', 'Written.\n')).toBe(true);
        expect(read('AGENTS.md')).toBe('Written.\n');
    });

    it('does not write over text that arrived after the read', () => {
        write('AGENTS.md', 'Read.\n');
        // Another program saves between the read and the write.
        write('AGENTS.md', 'Saved by someone else.\n');

        expect(replaceFileIfUnchanged(at('AGENTS.md'), 'Read.\n', 'Written.\n')).toBe(false);
        expect(read('AGENTS.md')).toBe('Saved by someone else.\n');
        expect(names()).toEqual(['.asnotes', 'AGENTS.md']);
    });

    it('does not write over a file that appeared after the read found none', () => {
        write('AGENTS.md', 'Created by someone else.\n');

        expect(replaceFileIfUnchanged(at('AGENTS.md'), null, 'Written.\n')).toBe(false);
        expect(read('AGENTS.md')).toBe('Created by someone else.\n');
    });

    it('does not bring back a file that was deleted after the read', () => {
        expect(replaceFileIfUnchanged(at('AGENTS.md'), 'Read.\n', 'Written.\n')).toBe(false);
        expect(fs.existsSync(at('AGENTS.md'))).toBe(false);
    });
});

describe('removeAgentInstructions', () => {
    it('deletes the files AS Notes made', () => {
        ensureAgentInstructions(target);

        const outcome = removeAgentInstructions(target);

        expect(outcome).toEqual({ format: 'removed', agents: 'removed', claude: 'removed' });
        expect(names()).toEqual(['.asnotes']);
        expect(fs.readdirSync(at('.asnotes'))).toEqual([]);
    });

    it('takes its sections out of files a person wrote in, and gives the files back', () => {
        write('AGENTS.md', '# House rules\n\nBe kind.\n');
        write('CLAUDE.md', 'Use British spelling.\n');
        ensureAgentInstructions(target);

        const outcome = removeAgentInstructions(target);

        expect(outcome).toEqual({ format: 'removed', agents: 'updated', claude: 'updated' });
        expect(read('AGENTS.md')).toBe('# House rules\n\nBe kind.\n');
        expect(read('CLAUDE.md')).toBe('Use British spelling.\n');
    });

    it('has nothing to do in a workspace without them', () => {
        write('AGENTS.md', 'Mine.\n');

        expect(removeAgentInstructions(target)).toEqual({ format: 'unchanged', agents: 'unchanged', claude: 'unchanged' });
        expect(read('AGENTS.md')).toBe('Mine.\n');
    });
});
