import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { addHeadingIds, generateToc, headingSlug } from '../src/toc.js';

/**
 * The table of contents links to the headings of its page. Every level 2 to 4 heading has an
 * entry, every entry leads to exactly one heading, and the entry shows the heading's text.
 *
 * Fixed seed and run count. `TOC_FUZZ_RUNS` and `TOC_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.TOC_FUZZ_SEED;
    return { numRuns: Number(process.env.TOC_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

function render(markdown: string): string {
    const md = new MarkdownIt({ html: true });
    addHeadingIds(md);
    return md.render(markdown);
}
const decode = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const entries = (toc: string) => [...toc.matchAll(/<li><a href="#([^"]*)">(.*?)<\/a><\/li>/g)].map(([, id, text]) => ({ id: id!, text: text! }));
const ids = (html: string) => [...html.matchAll(/<h[1-6] id="([^"]*)"/g)].map(([, id]) => id!);

describe('heading ids', () => {
    it('are the heading text in lower case, joined by hyphens', () => {
        expect(render('## Getting Started')).toBe('<h2 id="getting-started">Getting Started</h2>\n');
        expect(render('## What\'s new in 2.0?')).toBe('<h2 id="whats-new-in-20">What\'s new in 2.0?</h2>\n');
        expect(headingSlug('  A_b - c  ')).toBe('a_b-c');
    });

    it('are given to headings in any script', () => {
        expect(render('## 日本語')).toBe('<h2 id="日本語">日本語</h2>\n');
        expect(render('## Über uns')).toBe('<h2 id="über-uns">Über uns</h2>\n');
    });

    it('are "section" for a heading with no letter or digit', () => {
        expect(render('## ???\n\n## !!!')).toBe('<h2 id="section">???</h2>\n<h2 id="section-1">!!!</h2>\n');
    });

    it('differ for headings with the same text', () => {
        expect(ids(render('## Setup\n\ntext\n\n## Setup\n\n### Setup\n'))).toEqual(['setup', 'setup-1', 'setup-2']);
        // A numbered id that a later heading would have had by its own text is not given twice
        expect(ids(render('## Part\n\n## Part\n\n## Part 1\n'))).toEqual(['part', 'part-1', 'part-1-1']);
    });

    it('start again for each page', () => {
        const md = new MarkdownIt();
        addHeadingIds(md);
        expect(ids(md.render('## Setup'))).toEqual(['setup']);
        expect(ids(md.render('## Setup'))).toEqual(['setup']);
    });
});

describe('generateToc', () => {
    it('lists the level 2 to 4 headings, indented by level', () => {
        const toc = generateToc(render('# Title\n\n## One\n\n### Two\n\n#### Three\n\n##### Four\n'));
        expect(entries(toc)).toEqual([{ id: 'one', text: 'One' }, { id: 'two', text: 'Two' }, { id: 'three', text: 'Three' }]);
    });

    it('is empty for a page with no such heading', () => {
        expect(generateToc(render('# Title\n\nText\n'))).toBe('');
    });

    it('shows the text of a heading as the heading shows it', () => {
        const toc = generateToc(render('## A & B "q" \\<c\\>\n'));
        expect(toc).toContain('<a href="#a-b-q-c">A &amp; B &quot;q&quot; &lt;c&gt;</a>');
        expect(decode(entries(toc)[0]!.text)).toBe('A & B "q" <c>');
    });

    it('shows the text of emphasis, code and links without their tags', () => {
        const toc = generateToc(render('## Read *this* and `that` [here](https://example.com)\n'));
        expect(entries(toc)[0]!.text).toBe('Read this and that here');
    });

    it('lists a heading written over two lines', () => {
        expect(generateToc(render('One\ntwo\n---\n'))).toContain('<li><a href="#one-two">One\ntwo</a></li>');
    });

    it('gives every heading an entry that leads to it alone, with its text', () => {
        const word = fc.constantFrom('Setup', 'setup', 'Part', 'Part 1', 'A & B', '"q"', '<tag>', '日本語', 'Über', '???', '*em*', '`code`', '1.0', 'a_b', '-', 'C++', 'C#');
        const heading = fc.tuple(fc.integer({ min: 1, max: 6 }), fc.array(word, { minLength: 1, maxLength: 3 })).map(([level, words]) => ({ level, text: words.join(' ') }));
        fc.assert(
            fc.property(fc.array(heading, { minLength: 1, maxLength: 10 }), (headings) => {
                const html = render(headings.map((h) => `${'#'.repeat(h.level)} then ${h.text}\n\nText.\n`).join('\n'));
                const toc = entries(generateToc(html));

                // Every heading has an id, and no two the same
                const all = ids(html);
                expect(all).toHaveLength(headings.length);
                expect(new Set(all).size).toBe(all.length);

                // One entry for each level 2 to 4 heading, in order, leading to that heading
                const listed = headings.map((h, i) => ({ ...h, id: all[i]! })).filter((h) => h.level >= 2 && h.level <= 4);
                expect(toc.map((entry) => entry.id)).toEqual(listed.map((h) => h.id));

                // The entry shows what the heading shows
                const shown = [...html.matchAll(/<h[2-4] id="[^"]*">(.*?)<\/h[2-4]>/g)].map(([, inner]) => decode(inner!.replace(/<[^>]+>/g, '')));
                expect(toc.map((entry) => decode(entry.text))).toEqual(shown);
            }),
            fuzz(1000),
        );
    });
});
