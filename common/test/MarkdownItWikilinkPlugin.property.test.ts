import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { wikilinkPlugin } from '../src/MarkdownItWikilinkPlugin.js';
import { WikilinkService } from '../src/WikilinkService.js';

/**
 * The plugin turns `[[links]]` into anchors in the preview and in published pages. Wherever a
 * line is written (plain text, square brackets, the text of an image or a link, emphasis, a
 * table, after a bracket that never closes) rendering must not throw and must not lose text,
 * and a line inside code must stay as it is written.
 *
 * Fixed seed and run count. `WIKILINK_FUZZ_RUNS` and `WIKILINK_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.WIKILINK_FUZZ_SEED;
    return { numRuns: Number(process.env.WIKILINK_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const md = new MarkdownIt({ html: true });
wikilinkPlugin(md, { wikilinkService: new WikilinkService(), resolver: (name) => `page:${encodeURIComponent(name)}` });

/** Words with no brackets and nothing markdown reads as syntax inside a line. */
const word = fc.string({ maxLength: 12, unit: fc.constantFrom('a', 'b', 'Z', ' ', '-', '.', '#', '日', 'é', '1', ':') });
/** A line built from plain text, links, nested links and stray brackets. */
const line = fc.array(
    fc.oneof(
        word,
        word.map((name) => `[[${name}]]`),
        fc.tuple(word, word, word).map(([a, b, c]) => `[[${a}[[${b}]]${c}]]`),
        fc.constantFrom('[', ']', '[[', ']]', '[]', ']['),
    ),
    { maxLength: 8 },
).map((parts) => parts.join(''));
/** A line of plain text and whole links only: every bracket pair belongs to a link. */
const wellFormed = fc.array(
    fc.oneof(
        word,
        word.filter((w) => w.trim().length > 0).map((name) => `[[${name}]]`),
        fc.tuple(word, word.filter((w) => w.trim().length > 0), word).map(([a, b, c]) => `[[x${a}[[${b}]]${c}]]`),
    ),
    { maxLength: 8 },
).map((parts) => parts.join(''));

/**
 * Places a line can be written in. Each puts a word first, so the line is never read as a heading
 * or a list, and none adds one of the letters the lines are made of.
 */
const places: Record<string, (line: string) => string> = {
    'plain text': (l) => `Start ${l} end`,
    'square brackets': (l) => `Start [${l}] end`,
    'the text of an image': (l) => `Start ![${l}](picture.png) end`,
    'the text of a link': (l) => `Start [${l}](/go/there) end`,
    'emphasis': (l) => `Start *.${l}.* end`,
    'a table cell': (l) => `| Start | ${l} |\n| --- | --- |\n| ${l} | end |`,
    'after an unclosed bracket': (l) => `Start [ ${l} end`,
};
const place = fc.constantFrom(...Object.keys(places));

/** What a reader sees: the text of the page, and the text an image stands for. */
function visibleText(html: string): string {
    return html
        .replace(/<img[^>]*alt="([^"]*)"[^>]*>/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
/** The letters and digits lines are made of, in order: what must never be lost. */
const letters = (text: string) => text.replace(/[^abZ日é1]/g, '');

describe('wikilinkPlugin', () => {
    it('never throws and loses no letter, wherever the line is written', () => {
        fc.assert(
            fc.property(line, place, (text, where) => {
                const source = places[where]!(text);
                const html = md.render(source);
                expect(letters(visibleText(html))).toBe(letters(source));
            }),
            fuzz(3000),
        );
    });

    it('shows a line of text and whole links as the line without its double brackets, each name linked', () => {
        // A space keeps the brackets around the line apart from those of a link: "[[[a]]]" is read as the link "[a"
        const wrap = fc.constantFrom<(l: string) => string>((l) => `Start ${l} end`, (l) => `Start [see ${l} ] end`, (l) => `Start [ ${l} end`);
        fc.assert(
            fc.property(wellFormed, wrap, (text, around) => {
                const source = around(text);
                const html = md.render(source);
                const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim();
                expect(squeeze(visibleText(html))).toBe(squeeze(source.replace(/\[\[|\]\]/g, '')));
                // Every name written as a link is the target of an anchor
                for (const [, name] of text.matchAll(/\[\[([^[\]]*)\]\]/g)) {
                    // A colon cannot be in a file name, so the link goes to the name with "_" in its place
                    expect(html).toContain(`href="page:${encodeURIComponent(name!.replace(/:/g, '_'))}"`);
                }
            }),
            fuzz(2000),
        );
    });

    it('makes no link inside a code span, a fenced block or an indented block', () => {
        fc.assert(
            fc.property(line, fc.constantFrom('span', 'fence', 'indent'), (text, kind) => {
                fc.pre(kind !== 'span' || text.trim().length > 0);
                const source = kind === 'span' ? `Start \`${text}\` end` : kind === 'fence' ? `\`\`\`\n${text}\n\`\`\`` : `Start\n\n    x${text}`;
                const html = md.render(source);
                expect(html).not.toContain('<a ');
                const code = /<code>([\s\S]*)<\/code>/.exec(html)![1]!;
                const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim();
                expect(squeeze(code)).toBe(squeeze((kind === 'indent' ? 'x' : '') + text));
            }),
            fuzz(1500),
        );
    });
});
