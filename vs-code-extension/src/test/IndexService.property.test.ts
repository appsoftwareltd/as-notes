import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { IndexService } from '../IndexService.js';

/**
 * Reading task tags and indexing pages. A task's tags are whole words at its start, the rest of
 * its text is kept as written, and indexing a page twice gives what indexing it once gives.
 *
 * Fixed seed and run count. `INDEX_FUZZ_RUNS` and `INDEX_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.INDEX_FUZZ_SEED;
    return { numRuns: Number(process.env.INDEX_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const day = fc.integer({ min: 10, max: 28 }).map((d) => `2026-04-${d}`);
const tag = fc.oneof(fc.constantFrom('#P1', '#P2', '#P3', '#W'), day.map((d) => `#D-${d}`), day.map((d) => `#C-${d}`));
/** Words that begin like a tag and are not one. */
const nearTag = fc.constantFrom('#Waiting', '#W2', '#P12', '#P4', '#Priority', '#D-2026-04-011', '#D-soon', '#W-1', '#P1x');
const word = fc.oneof(fc.stringMatching(/^[A-Za-z]{1,8}$/), nearTag, fc.constantFrom('[[Page]]', '#tag', 'C#', '日本'));

describe('parseTaskMeta', () => {
    it('takes whole tags from the start and keeps the rest of the text', () => {
        fc.assert(
            fc.property(fc.array(tag, { maxLength: 5 }), fc.array(word, { maxLength: 5 }), fc.boolean(), (tags, words, trailing) => {
                const body = words.join(' ');
                const meta = IndexService.parseTaskMeta([...tags, body].filter(Boolean).join(' ') + (trailing ? ' ' : ''));
                expect(meta.cleanText).toBe(body);
                expect(meta.waiting).toBe(tags.includes('#W') ? 1 : 0);
                const first = (prefix: string) => tags.find((t) => t.startsWith(prefix))?.slice(prefix.length) ?? null;
                expect(meta.priority).toBe(first('#P') === null ? null : Number(first('#P')));
                expect(meta.dueDate).toBe(first('#D-'));
                expect(meta.completionDate).toBe(first('#C-'));
            }),
            fuzz(2000),
        );
    });
});

const line = fc.oneof(
    fc.tuple(fc.constantFrom('', '  ', '\t', '    '), fc.constantFrom('- [ ] ', '- [x] ', '* [X] ', '- ', ''), fc.array(word, { maxLength: 4 })).map(([i, b, w]) => i + b + w.join(' ')),
    fc.constantFrom('[[A]] and [[B]]', '[[[[A]] B]]', '[[', ']]', '[[A', '---', '# Title', '```'),
);
const content = fc.tuple(fc.array(line, { maxLength: 12 }), fc.constantFrom('\n', '\r\n')).map(([lines, eol]) => lines.join(eol));

describe('indexing', () => {
    it('is the same once or twice, whatever was indexed before, and leaves nothing when removed', async () => {
        await fc.assert(
            fc.asyncProperty(content, content, content, async (before, text, other) => {
                const snapshot = (index: IndexService, page: string) => {
                    const { id } = index.getPageByPath(page)!;
                    const links = index.getLinksForPage(id).map((l) => [l.page_name, l.line, l.start_col, l.end_col, l.depth, l.context]);
                    const tasks = index.getTasksForPage(id).map((t) => [t.line, t.text, t.done, t.priority, t.waiting, t.due_date]);
                    return { links, tasks };
                };
                const fresh = new IndexService(':memory:');
                await fresh.initInMemory();
                fresh.indexFileContent('Page.md', 'Page.md', text, 1);

                const used = new IndexService(':memory:');
                await used.initInMemory();
                used.indexFileContent('Other.md', 'Other.md', other, 1);
                const otherBefore = snapshot(used, 'Other.md');
                used.indexFileContent('Page.md', 'Page.md', before, 1);
                used.indexFileContent('Page.md', 'Page.md', text, 2);
                used.indexFileContent('Page.md', 'Page.md', text, 3);

                expect(snapshot(used, 'Page.md')).toEqual(snapshot(fresh, 'Page.md'));
                expect(snapshot(used, 'Other.md')).toEqual(otherBefore);

                used.removePage('Page.md');
                expect(used.getPageByPath('Page.md')).toBeUndefined();
                expect(used.getTotalLinkCount()).toBe(otherBefore.links.length);
                expect(used.getTaskCounts().total).toBe(otherBefore.tasks.length);
                fresh.close();
                used.close();
            }),
            fuzz(150),
        );
    });

    it('lists as a task every line a person can tick, in both line endings', async () => {
        await fc.assert(
            fc.asyncProperty(content, async (text) => {
                const index = new IndexService(':memory:');
                await index.initInMemory();
                index.indexFileContent('Page.md', 'Page.md', text, 1);
                const tasks = index.getTasksForPage(index.getPageByPath('Page.md')!.id);
                const expected = text.split(/\r?\n/).map((l, i) => ({ i, m: /^\s*[-*]\s+\[([ xX])\](?=\s|$)/.exec(l) })).filter((x) => x.m).map((x) => [x.i, x.m![1] !== ' ']);
                expect(tasks.map((t) => [t.line, Boolean(t.done)])).toEqual(expected);
                index.close();
            }),
            fuzz(150),
        );
    });
});
