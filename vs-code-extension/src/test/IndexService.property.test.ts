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

/**
 * Names that resolve. A link is written with the page's or the alias's own words; the file
 * service and the hover ask the index with the file name those words make, where the
 * characters a file name cannot hold are `_`. Either form finds the page, in any case.
 */
const aliasWord = fc.constantFrom('Project', 'Alpha', 'plan', 'Q&A', 'a/b', 'What?', 'x: y', 'C:\\notes', '"quoted"', 'A*', 'under_score', '日本');
const aliasName = fc.array(aliasWord, { minLength: 1, maxLength: 3 }).map((w) => w.join(' '));
const sanitise = (name: string) => name.replace(/[\/\?<>\\:\*\|":]/g, '_');
const recase = (name: string, how: number) => (how === 0 ? name : how === 1 ? name.toUpperCase() : name.toLowerCase());

describe('names that resolve', () => {
    it('finds the page of every alias, by its words and by the file name they make, in any case', async () => {
        await fc.assert(
            fc.asyncProperty(fc.uniqueArray(aliasName, { minLength: 1, maxLength: 4, selector: (a) => sanitise(a).toLowerCase() }), fc.nat(2), async (aliases, how) => {
                const index = new IndexService(':memory:');
                await index.initInMemory();
                const yaml = aliases.map((a) => `  - "${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join('\n');
                index.indexFileContent('notes/Canonical.md', 'Canonical.md', `---\naliases:\n${yaml}\n---\n# Canonical`, 1);
                index.indexFileContent('Other.md', 'Other.md', '# Other', 1);
                const stored = index.getAliasesForPage(index.getPageByPath('notes/Canonical.md')!.id).map((a) => a.alias_name);
                expect(stored.length).toBeGreaterThan(0);

                for (const alias of stored) {
                    expect(index.resolveAlias(recase(alias, how))?.path, alias).toBe('notes/Canonical.md');
                    expect(index.resolveAlias(recase(sanitise(alias), how))?.path, sanitise(alias)).toBe('notes/Canonical.md');
                    expect(index.resolvePageByFilename(`${recase(sanitise(alias), how)}.md`)?.page.path).toBe('notes/Canonical.md');
                }
                index.close();
            }),
            fuzz(150),
        );
    });

    it('lists as a forward reference no link that resolves to a page or an alias', async () => {
        const pageName = fc.constantFrom('My Page', 'Plan', 'Garden', 'x: y', 'Q&A');
        await fc.assert(
            fc.asyncProperty(
                fc.uniqueArray(pageName, { maxLength: 3, selector: (p) => sanitise(p).toLowerCase() }),
                fc.array(aliasName, { maxLength: 2 }),
                fc.array(fc.tuple(fc.oneof(pageName, aliasName), fc.nat(2)), { maxLength: 6 }),
                async (pages, aliases, links) => {
                    const index = new IndexService(':memory:');
                    await index.initInMemory();
                    for (const page of pages) {
                        index.indexFileContent(`${sanitise(page)}.md`, `${sanitise(page)}.md`, `# ${page}`, 1);
                    }
                    const yaml = aliases.map((a) => `  - "${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join('\n');
                    index.indexFileContent('Canonical.md', 'Canonical.md', aliases.length ? `---\naliases:\n${yaml}\n---\n` : '', 1);
                    const text = links.map(([name, how]) => `[[${recase(name, how)}]]`).join(' and ');
                    index.indexFileContent('Source.md', 'Source.md', text, 1);

                    const forward = index.getForwardReferencedPages();
                    for (const ref of forward) {
                        expect(index.resolvePageByFilename(ref.page_filename), ref.page_name).toBeUndefined();
                    }
                    // And every link that resolves to nothing is listed.
                    const linked = index.getLinksForPage(index.getPageByPath('Source.md')!.id);
                    const unresolved = new Set(linked.filter((l) => !index.resolvePageByFilename(l.page_filename)).map((l) => l.page_filename));
                    expect(new Set(forward.map((f) => f.page_filename))).toEqual(unresolved);
                    index.close();
                },
            ),
            fuzz(150),
        );
    });
});
