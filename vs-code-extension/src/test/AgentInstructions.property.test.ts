import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
    SECTION_END,
    buildAgentsSection,
    buildClaudeSection,
    planClaudeFile,
    planSection,
    sectionBegin,
} from '../AgentInstructions.js';

/**
 * AS Notes owns one section of `AGENTS.md` and `CLAUDE.md`; the rest is the person's. For any
 * file a person could have written, with any number of sections left in it by earlier
 * releases or by a merge in git:
 *
 * - writing the section never changes a character outside a section;
 * - the file ends up with exactly one section, and writing again changes nothing;
 * - taking the section out of a file it was added to gives the file back;
 * - a file whose markers are not in pairs is never written.
 *
 * Fixed seed and run count. `AGENT_FUZZ_RUNS` and `AGENT_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.AGENT_FUZZ_SEED;
    return { numRuns: Number(process.env.AGENT_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261211 : Number(seed) };
}

const SECTION = buildAgentsSection();
const BEGIN = '<!-- BEGIN AS NOTES';

const eols = fc.constantFrom('\n', '\r\n');

/** A line a person could write: anything on one line that is not one of the markers. */
const line = fc.oneof(
    fc.string({ maxLength: 30 }),
    fc.constantFrom('', '', '# Rules', '- [ ] A task', '<!-- a comment -->', '@AGENTS.md', '-->', '<!--', '  indented', '```'),
).map(text => text.replace(/[\r\n]/g, ' ')).filter(text => !text.includes('BEGIN AS NOTES') && !text.includes('END AS NOTES'));

/** Text a person wrote, as lines. */
const lines = fc.array(line, { maxLength: 6 });

/** A section as some release wrote it: any wording of the opening comment, any body. */
const anySection = fc.oneof(
    fc.constant(SECTION),
    fc.constant(buildClaudeSection()),
    fc.tuple(fc.string({ maxLength: 20 }), lines).map(([wording, body]) => [
        `${BEGIN}${wording.replace(/[\r\n]|-->/g, ' ')} -->`,
        ...body,
        SECTION_END,
    ].join('\n')),
);

/** A file: the person's text with sections between its parts, in one kind of line ending. */
const fileParts = fc.record({
    eol: eols,
    parts: fc.array(lines, { minLength: 1, maxLength: 4 }),
    sections: fc.array(anySection, { maxLength: 3 }),
    finalNewline: fc.boolean(),
});

interface Built { text: string; own: string[]; eol: string; sections: number }

function build({ eol, parts, sections, finalNewline }: { eol: string; parts: string[][]; sections: string[]; finalNewline: boolean }): Built {
    const pieces: string[] = [];
    const own: string[] = [];
    let used = 0;
    parts.forEach((part, i) => {
        pieces.push(...part);
        own.push(...part);
        if (i < parts.length - 1 && used < sections.length) {
            pieces.push(...sections[used++].split('\n'));
        }
    });
    const text = pieces.join(eol) + (finalNewline && pieces.length > 0 ? eol : '');
    return { text, own, eol, sections: used };
}

const files = fileParts.map(build);

function apply(existing: string | null, section: string | null): string | null {
    const plan = planSection(existing, section);
    if (plan.kind === 'damaged') { throw new Error('a file built in pairs was called damaged'); }
    if (plan.kind === 'write') { return plan.text; }
    if (plan.kind === 'delete') { return null; }
    return existing;
}

function count(text: string, needle: string): number {
    return text.split(needle).length - 1;
}

/** The person's lines of a text: every line outside a section, without the blank ones. */
function ownLines(text: string): string[] {
    const kept: string[] = [];
    let inside = false;
    for (const each of text.split(/\r?\n/)) {
        if (each.startsWith(BEGIN)) { inside = true; continue; }
        if (each === SECTION_END) { inside = false; continue; }
        if (!inside && each !== '') { kept.push(each); }
    }
    return kept;
}

describe('the AS Notes section in a file a person owns', () => {
    it('ends up there exactly once, and writing it again changes nothing', () => {
        fc.assert(fc.property(files, ({ text }) => {
            const written = apply(text, SECTION)!;
            expect(count(written, BEGIN)).toBe(1);
            expect(count(written, SECTION_END)).toBe(1);
            expect(written).toContain(SECTION.replace(/\n/g, lineEnding(written)));
            expect(planSection(written, SECTION)).toEqual({ kind: 'unchanged' });
        }), fuzz(2000));
    });

    it('never changes a line the person wrote, nor the order of their lines', () => {
        fc.assert(fc.property(files, ({ text, own }) => {
            const written = apply(text, SECTION)!;
            expect(ownLines(written)).toEqual(own.filter(each => each !== ''));
        }), fuzz(2000));
    });

    it('is appended to a file that has none, with every character of the file kept before it', () => {
        fc.assert(fc.property(lines, eols, fc.boolean(), (own, eol, finalNewline) => {
            const text = own.join(eol) + (finalNewline && own.length > 0 ? eol : '');
            const written = apply(text, SECTION)!;
            if (text === '') {
                expect(written).toBe(SECTION + '\n');
                return;
            }
            expect(written.startsWith(text)).toBe(true);
            const added = written.slice(text.length);
            const fileEol = lineEnding(text);
            expect(added.endsWith(SECTION.replace(/\n/g, fileEol) + fileEol)).toBe(true);
            expect(added.slice(0, added.length - SECTION.replace(/\n/g, fileEol).length - fileEol.length).replace(/\r?\n/g, '')).toBe('');
        }), fuzz(2000));
    });

    it('comes out again, giving back the file it was added to', () => {
        fc.assert(fc.property(lines, eols, fc.boolean(), (own, eol, finalNewline) => {
            const text = own.join(eol) + (finalNewline && own.length > 0 ? eol : '');
            const written = apply(text, SECTION)!;
            const removed = apply(written, null);
            if (text.trim() === '') {
                expect(removed).toBeNull();
                return;
            }
            // The file comes back; only blank lines at its very end may differ.
            expect(removed!.replace(/(\r?\n)+$/, '')).toBe(text.replace(/(\r?\n)+$/, ''));
            expect(removed!.endsWith(lineEnding(text))).toBe(true);
        }), fuzz(2000));
    });

    it('leaves no section behind when it is taken out, whatever sections the file held', () => {
        fc.assert(fc.property(files, ({ text, own }) => {
            const removed = apply(text, null);
            if (removed === null) {
                expect(own.every(each => each.trim() === '')).toBe(true);
                return;
            }
            expect(count(removed, BEGIN)).toBe(0);
            expect(count(removed, SECTION_END)).toBe(0);
            expect(ownLines(removed)).toEqual(own.filter(each => each !== ''));
        }), fuzz(2000));
    });

    it('keeps one kind of line ending in a file', () => {
        fc.assert(fc.property(files, ({ text, eol }) => {
            fc.pre(text.includes(eol));
            const written = apply(text, SECTION)!;
            if (eol === '\r\n') {
                expect(/(^|[^\r])\n/.test(written)).toBe(false);
            } else {
                expect(written.includes('\r')).toBe(false);
            }
        }), fuzz(1000));
    });

    it('is never written into a file whose markers are not in pairs', () => {
        const marker = fc.constantFrom(sectionBegin(), SECTION_END, `${BEGIN} and the comment stays open`);
        const damaged = fc.array(fc.oneof(line, marker), { minLength: 1, maxLength: 8 })
            .map(parts => parts.join('\n'))
            .filter(text => !inPairs(text));
        fc.assert(fc.property(damaged, (text) => {
            expect(planSection(text, SECTION)).toEqual({ kind: 'damaged' });
            expect(planSection(text, null)).toEqual({ kind: 'damaged' });
            expect(planClaudeFile(text)).toEqual({ kind: 'damaged' });
        }), fuzz(2000));
    });
});

describe('the import in CLAUDE.md', () => {
    it('is there exactly once, whether the person or AS Notes wrote it, and settles in one write', () => {
        fc.assert(fc.property(files, ({ text }) => {
            const plan = planClaudeFile(text);
            expect(plan.kind).not.toBe('damaged');
            const written = plan.kind === 'write' ? plan.text : text;
            const sections = count(written, BEGIN);
            const own = ownLines(written).join('\n');
            const personImports = /(^|\s)@AGENTS\.md(\s|$)/.test(own.replace(/```[\s\S]*?```/g, ''));
            // One import: the person's own, or the section's.
            if (sections === 0) { expect(personImports).toBe(true); }
            expect(sections).toBeLessThanOrEqual(1);
            expect(planClaudeFile(written)).toEqual({ kind: 'unchanged' });
        }), fuzz(2000));
    });
});

function lineEnding(text: string): string {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * An independent reading of "the markers are in pairs", by walking the lines: an opening whose
 * comment closes before its end marker, then that end marker, any number of times.
 */
function inPairs(text: string): boolean {
    let open = false;
    let commentClosed = false;
    for (const each of text.split('\n')) {
        const begins = each.includes(BEGIN);
        const ends = each.includes(SECTION_END);
        if (begins && ends) { return false; }
        if (begins) {
            if (open) { return false; }
            open = true;
            commentClosed = each.slice(each.indexOf(BEGIN) + BEGIN.length).includes('-->');
        } else if (ends) {
            if (!open || !commentClosed) { return false; }
            open = false;
        } else if (open && each.includes('-->')) {
            commentClosed = true;
        }
    }
    return !open;
}
