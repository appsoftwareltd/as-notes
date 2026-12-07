import fc from 'fast-check';
import katex from 'katex';
import MarkdownIt from 'markdown-it';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mathPlugin } from '../src/MathPlugin.js';

/**
 * Math is read from the source as it is written. What is between two dollar signs reaches KaTeX
 * unchanged, whatever markdown would have made of its backslashes, stars and underscores. A
 * dollar sign written `\$`, or inside raw HTML or code, never starts math.
 *
 * Fixed seed and run count. `MATH_FUZZ_RUNS` and `MATH_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.MATH_FUZZ_SEED;
    return { numRuns: Number(process.env.MATH_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const md = new MarkdownIt({ html: true });
md.use(mathPlugin);

/** LaTeX made of the pieces markdown reads as its own syntax: escapes, emphasis, links, entities, HTML. */
const latex = fc
    .array(fc.constantFrom('a', 'x_1', 'b*c*d', '\\{', '\\}', '\\%', '\\\\', '\\$', '\\frac{1}{2}', '[y](z)', '&amp;', '<', '>', '_i_', '**', ' ', '+', '^2', '\\alpha', '|'), { minLength: 1, maxLength: 8 })
    .map((pieces) => pieces.join(''))
    // A backslash at the very end would escape the closing dollar sign
    .filter((source) => source.trim().length > 0 && !/(^|[^\\])(\\\\)*\\$/.test(source.trim()));
/** Prose with no dollar sign of its own. */
const prose = fc.array(fc.constantFrom('word', ' ', 'and', '*em*', '`code`', '1 < 2', '&amp;'), { maxLength: 4 }).map((words) => words.join(' '));

describe('mathPlugin', () => {
    let rendered: string[];
    beforeEach(() => {
        rendered = [];
        vi.spyOn(katex, 'renderToString').mockImplementation((source: string) => {
            rendered.push(source);
            return '<span class="katex">math</span>';
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it('gives KaTeX exactly what is written between the dollar signs', () => {
        fc.assert(
            fc.property(prose, fc.array(fc.tuple(latex, fc.boolean(), prose), { minLength: 1, maxLength: 3 }), (start, spans) => {
                rendered = [];
                const source = `Start ${start} ` + spans.map(([tex, display, after]) => (display ? `$$${tex}$$` : `$${tex}$`) + ` then ${after} `).join('');
                md.render(source);
                expect(rendered).toEqual(spans.map(([tex]) => tex.trim()));
            }),
            fuzz(1500),
        );
    });

    it('makes no math of dollar signs that are escaped, in raw HTML or in code', () => {
        const dollars = fc.array(
            fc.constantFrom('\\$5', '\\$', 'costs \\$10', '<span title="from $5 to $10">cheap</span>', '<a href="?a=$1&b=$2">x</a>', '`echo $HOME $PATH`', 'word', '*em*', ' and '),
            { minLength: 1, maxLength: 8 },
        );
        fc.assert(
            fc.property(dollars, (pieces) => {
                rendered = [];
                const html = md.render(`Start ${pieces.join(' ')} end`);
                expect(rendered).toEqual([]);
                // The raw HTML is in the page as it was written
                for (const piece of pieces) if (piece.startsWith('<')) expect(html).toContain(piece);
                expect(html).not.toContain('\\$');
            }),
            fuzz(1000),
        );
    });

    it('never throws, wherever dollar signs are written', () => {
        const any = fc.array(fc.constantFrom('$', '$$', '\\', '[', ']', '(', ')', '*', '_', '`', ' ', 'a', '\n', '<b>', '!', '|'), { maxLength: 16 }).map((pieces) => pieces.join(''));
        fc.assert(
            fc.property(any, (source) => {
                expect(typeof md.render(source)).toBe('string');
            }),
            fuzz(3000),
        );
    });
});
