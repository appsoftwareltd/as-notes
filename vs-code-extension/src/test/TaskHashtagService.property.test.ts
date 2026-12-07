import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * The commands that set a task's priority, waiting mark and dates, against the index's reading
 * of the same line (`IndexService.parseTaskMeta`). A tag is a whole token in the block right
 * after the checkbox, and nothing else: a command changes what the index reads as that tag and
 * leaves every other character of the task's text alone, also text that only looks like a tag
 * (`doc#P2`, `#P1234`, `#Waiting`).
 *
 * Fixed seed and run count. `HASHTAG_FUZZ_RUNS` and `HASHTAG_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.HASHTAG_FUZZ_SEED;
    return { numRuns: Number(process.env.HASHTAG_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

vi.mock('vscode', () => ({}));

import { applyTagToTaskLine } from '../TaskHashtagService.js';
import { IndexService } from '../IndexService.js';

/** The task's text as the index reads the line, or undefined when the line is not a task. */
function read(line: string) {
    const m = /^(\s*)([-*])\s+\[[ xX]\](?:\s|$)(.*)/.exec(line);
    return m ? IndexService.parseTaskMeta(m[3]!) : undefined;
}

const indent = fc.constantFrom('', '  ', '\t', '    ');
const checkbox = fc.constantFrom('- [ ]', '- [x]', '* [ ]', '-  [X]');
const tagToken = fc.constantFrom('#P1', '#P2', '#P3', '#W', '#D-2026-12-07', '#C-2026-01-31');
/** Words of a task, among them every shape that begins or ends like a tag and is not one. */
const word = fc.constantFrom(
    'read', 'https://example.test/doc#P2', 'ticket', '#P1234', '#P12', '#P', '#Waiting', '#W', '#P1',
    'today', '#D-2026-13-99x', '#D-2026-12-07', 'a#W', '#project', '(#P2)', 'follow up', '#C-2026-01-31',
);
const gap = fc.constantFrom(' ', '  ', ' \t');
const taskLine = fc.record({
    indent,
    checkbox,
    tags: fc.array(tagToken, { maxLength: 4 }),
    words: fc.array(word, { maxLength: 6 }),
    gap,
    tail: fc.constantFrom('', ' '),
}).map(({ indent: i, checkbox: c, tags, words, gap: g, tail }) => {
    // The text starts at the first word that is not a tag: put a plain word before tag-like ones.
    const text = words.length > 0 && /^#(P[123]|W|[DC]-\d{4}-\d{2}-\d{2})$/.test(words[0]!) ? ['note', ...words] : words;
    const rest = [...tags, ...text];
    return rest.length === 0 ? `${i}${c}${tail}` : `${i}${c}${g}${rest.join(g)}${tail}`;
});
const command = fc.constantFrom('#P1', '#P2', '#P3', '#W', '#D-2027-02-03', '#C-2027-02-04');

describe('applyTagToTaskLine', () => {
    it('changes what the index reads as that tag, and no other text of the task', () => {
        fc.assert(
            fc.property(taskLine, command, (line, tag) => {
                const before = read(line)!;
                const result = applyTagToTaskLine(line, tag)!;
                const after = read(result.line)!;

                // The words of the task are the same words.
                expect(after.cleanText).toBe(before.cleanText);

                const expected = { ...before };
                if (tag.startsWith('#P')) {
                    const asked = Number(tag[2]);
                    expected.priority = before.priority === asked ? null : asked;
                } else if (tag === '#W') {
                    expected.waiting = before.waiting ? 0 : 1;
                } else if (tag.startsWith('#D-')) {
                    expected.dueDate = tag.slice(3);
                } else {
                    expected.completionDate = tag.slice(3);
                }
                expect(after).toEqual(expected);

                // Indent, bullet and checkbox are as they were.
                const head = /^\s*[-*]\s+\[[ xX]\]/.exec(line)![0];
                expect(result.line.startsWith(head)).toBe(true);
            }),
            fuzz(3000),
        );
    });

    it('turns a priority or the waiting mark off and on again when it is asked for again', () => {
        fc.assert(
            fc.property(taskLine, fc.constantFrom('#P1', '#P2', '#P3', '#W'), (line, tag) => {
                const once = applyTagToTaskLine(line, tag)!.line;
                const twice = applyTagToTaskLine(once, tag)!.line;
                const thrice = applyTagToTaskLine(twice, tag)!.line;
                // On, off, on: the third time reads as the first did. (The tag may stand
                // elsewhere in the block: a tag taken off and put back goes to its end.)
                expect(read(thrice)).toEqual(read(once));
                expect(read(twice)).not.toEqual(read(once));
                expect(read(twice)!.cleanText).toBe(read(line)!.cleanText);
            }),
            fuzz(1500),
        );
    });

    it('sets a date once however often it is asked for', () => {
        fc.assert(
            fc.property(taskLine, fc.constantFrom('#D-2027-02-03', '#C-2027-02-04'), (line, tag) => {
                const once = applyTagToTaskLine(line, tag)!.line;
                expect(applyTagToTaskLine(once, tag)!.line).toBe(once);
            }),
            fuzz(1000),
        );
    });

    it('leaves text that only looks like a tag as it is', () => {
        expect(applyTagToTaskLine('- [ ] read https://example.test/doc#P2 today', '#P1')!.line)
            .toBe('- [ ] #P1 read https://example.test/doc#P2 today');
        expect(applyTagToTaskLine('- [ ] ticket #P1234 follow up', '#P1')!.line)
            .toBe('- [ ] #P1 ticket #P1234 follow up');
        expect(applyTagToTaskLine('- [ ] ticket #P12 follow up', '#P1')!.line)
            .toBe('- [ ] #P1 ticket #P12 follow up');
        expect(applyTagToTaskLine('- [ ] call about #W later', '#W')!.line)
            .toBe('- [ ] #W call about #W later');
        expect(applyTagToTaskLine('- [ ] #P2 pay #D-2026-01-01 invoice', '#D-2027-02-03')!.line)
            .toBe('- [ ] #P2 #D-2027-02-03 pay #D-2026-01-01 invoice');
    });

    it('replaces, removes and adds the tags of the leading block', () => {
        expect(applyTagToTaskLine('  - [x] #P1 #W water the garden', '#P3')!.line).toBe('  - [x] #P3 #W water the garden');
        expect(applyTagToTaskLine('  - [x] #P1 #W water the garden', '#P1')!.line).toBe('  - [x] #W water the garden');
        expect(applyTagToTaskLine('  - [x] #P1 #W water the garden', '#W')!.line).toBe('  - [x] #P1 water the garden');
        expect(applyTagToTaskLine('- [ ] #D-2026-01-01 pay', '#D-2027-02-03')!.line).toBe('- [ ] #D-2027-02-03 pay');
        expect(applyTagToTaskLine('- [ ]', '#P2')!.line).toBe('- [ ] #P2');
    });

    it('is not for a line that is not a task', () => {
        expect(applyTagToTaskLine('plain #P1 text', '#P2')).toBeUndefined();
        expect(applyTagToTaskLine('- a bullet', '#W')).toBeUndefined();
        expect(applyTagToTaskLine('- [x]done', '#W')).toBeUndefined();
    });
});
