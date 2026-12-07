import { describe, it, expect } from 'vitest';
import MarkdownIt from 'markdown-it';
import { mathPlugin, mathSpanAt } from '../src/MathPlugin.js';
import { mermaidPlugin } from '../src/MermaidPlugin.js';

function render(markdown: string): string {
    const md = new MarkdownIt({ html: true });
    md.use(mathPlugin);
    return md.render(markdown);
}

/** A line as the plugin reads it: text, inline math and display math, in order. */
function parts(markdown: string): { type: string; content: string }[] {
    const md = new MarkdownIt({ html: true });
    md.use(mathPlugin);
    const out: { type: string; content: string }[] = [];
    for (const token of md.parseInline(markdown, {})[0]!.children ?? []) {
        const type = token.type === 'math_inline' ? (token.markup === '$$' ? 'display' : 'inline') : 'text';
        const last = out[out.length - 1];
        if (type === 'text' && last?.type === 'text') last.content += token.content;
        else out.push({ type, content: token.content });
    }
    return out;
}

describe('math in a line of markdown', () => {
    it('should parse inline math', () => {
        expect(parts('the value is $x + 1$ here')).toEqual([
            { type: 'text', content: 'the value is ' },
            { type: 'inline', content: 'x + 1' },
            { type: 'text', content: ' here' },
        ]);
    });

    it('should parse display math', () => {
        expect(parts('$$E = mc^2$$')).toEqual([
            { type: 'display', content: 'E = mc^2' },
        ]);
    });

    it('should read an escaped dollar sign as a dollar sign', () => {
        // The source has a backslash before the first dollar: markdown shows "$5", and it opens no math
        expect(parts('price is \\$5 and $x$')).toEqual([
            { type: 'text', content: 'price is $5 and ' },
            { type: 'inline', content: 'x' },
        ]);
    });

    it('should ignore empty math regions', () => {
        // Whitespace-only content between delimiters is not treated as math
        expect(parts('a $  $ b')).toEqual([
            { type: 'text', content: 'a $  $ b' },
        ]);
    });

    it('should handle multiple inline math regions', () => {
        expect(parts('$a$ and $b$')).toEqual([
            { type: 'inline', content: 'a' },
            { type: 'text', content: ' and ' },
            { type: 'inline', content: 'b' },
        ]);
    });

    it('should handle mixed inline and display math', () => {
        expect(parts('inline $x$ then $$y$$')).toEqual([
            { type: 'text', content: 'inline ' },
            { type: 'inline', content: 'x' },
            { type: 'text', content: ' then ' },
            { type: 'display', content: 'y' },
        ]);
    });

    it('should return text-only for strings without dollar signs', () => {
        expect(parts('no math here')).toEqual([
            { type: 'text', content: 'no math here' },
        ]);
    });

    it('should handle unmatched single dollar sign', () => {
        expect(parts('price is $5 but no closing')).toEqual([
            { type: 'text', content: 'price is $5 but no closing' },
        ]);
    });

    it('should not read math across a line break', () => {
        expect(parts('costs $5 today\nand $6 tomorrow').some((part) => part.type !== 'text')).toBe(false);
    });

    it('should give KaTeX the LaTeX as it is written, with its backslashes, stars and underscores', () => {
        expect(parts('$\\{a, b\\}$ and $50\\%$ and $a*b*c$ and $x_1 + x_2$ and $a \\$ b$')).toEqual([
            { type: 'inline', content: '\\{a, b\\}' },
            { type: 'text', content: ' and ' },
            { type: 'inline', content: '50\\%' },
            { type: 'text', content: ' and ' },
            { type: 'inline', content: 'a*b*c' },
            { type: 'text', content: ' and ' },
            { type: 'inline', content: 'x_1 + x_2' },
            { type: 'text', content: ' and ' },
            { type: 'inline', content: 'a \\$ b' },
        ]);
    });
});

describe('mathSpanAt', () => {
    it('finds the span that starts at a position, and nothing elsewhere', () => {
        expect(mathSpanAt('a $x$ b', 2)).toEqual({ content: 'x', display: false, end: 5 });
        expect(mathSpanAt('a $$ x $$ b', 2)).toEqual({ content: 'x', display: true, end: 9 });
        expect(mathSpanAt('a $x$ b', 0)).toBeNull();
        expect(mathSpanAt('a $x b', 2)).toBeNull();
        // Within the limit it is given
        expect(mathSpanAt('$x$', 0, 2)).toBeNull();
    });
});

describe('MathPlugin', () => {
    describe('inline math', () => {
        it('should render inline $...$ math with KaTeX', () => {
            const html = render('The value is $x + 1$ here.');
            expect(html).toContain('katex');
            expect(html).not.toContain('$x + 1$');
        });

        it('should render multiple inline math expressions', () => {
            const html = render('$a$ and $b$');
            expect(html).toContain('katex');
            // Should contain two katex renderings
            const matches = html.match(/class="katex"/g);
            expect(matches).toBeTruthy();
            expect(matches!.length).toBeGreaterThanOrEqual(2);
        });
    });

    describe('display math', () => {
        it('should render display $$...$$ math with KaTeX', () => {
            const html = render('$$E = mc^2$$');
            expect(html).toContain('katex');
            expect(html).toContain('katex-display');
        });

        it('should render multi-line $$ display math (delimiters on own lines)', () => {
            const html = render('$$\n\\frac{dP}{dt} = rP\\left(1 - \\frac{P}{K}\\right)\n$$');
            expect(html).toContain('katex');
            expect(html).toContain('katex-display');
            expect(html).not.toContain('$$');
        });

        it('should render multi-line $$ display math with blank lines', () => {
            const html = render('$$\n\n\\frac{a}{b}\n\n$$');
            expect(html).toContain('katex');
            expect(html).toContain('katex-display');
        });

        it('should handle empty multi-line $$ block', () => {
            const html = render('$$\n\n$$');
            expect(html.trim()).toBe('');
        });

        it('should render multi-line $$ with multiple content lines', () => {
            const html = render('$$\na + b\n= c + d\n$$');
            expect(html).toContain('katex');
            expect(html).toContain('katex-display');
        });
    });

    describe('fenced code blocks', () => {
        it('should render ```math blocks as display math', () => {
            const html = render('```math\nE = mc^2\n```');
            expect(html).toContain('katex');
            expect(html).toContain('katex-display');
        });

        it('should render ```latex blocks as display math', () => {
            const html = render('```latex\n\\frac{a}{b}\n```');
            expect(html).toContain('katex');
            expect(html).toContain('frac');
        });

        it('should not affect other fenced code blocks', () => {
            const html = render('```javascript\nconst x = 1;\n```');
            expect(html).toContain('<code');
            expect(html).not.toContain('katex');
        });

        it('should handle empty math fenced block gracefully', () => {
            const html = render('```math\n\n```');
            // Empty blocks should produce no output
            expect(html.trim()).toBe('');
        });
    });

    describe('error handling', () => {
        it('should show LaTeX that cannot be parsed as its source, marked as an error', () => {
            const html = render('Before $\\frac{a$ after');
            expect(html).toMatch(/^<p>Before <span class="katex-error" title="ParseError: [^"]*"[^>]*>\\frac\{a<\/span> after<\/p>\n$/);
        });

        it('should show an unknown command in the error colour, and the rest of the expression', () => {
            const html = render('$\\unknowncommand + x$');
            expect(html).toContain('class="katex"');
            expect(html).toContain('<mstyle mathcolor="#cc0000"><mtext>\\unknowncommand</mtext></mstyle>');
        });
    });

    describe('escaped dollar signs', () => {
        it('should not treat escaped \\$ as math delimiters', () => {
            // Two escaped dollars: with one, there is nothing that could be math
            const html = render('Price is \\$5 and \\$10 today.');
            expect(html).toBe('<p>Price is $5 and $10 today.</p>\n');
        });

        it('should keep an escaped dollar inside math', () => {
            const html = render('$a \\$ b$');
            expect(html).toContain('class="katex"');
            expect(html).toContain('<annotation encoding="application/x-tex">a \\$ b</annotation>');
        });
    });

    describe('what is not math', () => {
        it('should leave a dollar sign in a raw HTML attribute alone', () => {
            const html = render('<span title="from $5 to $10">cheap</span>');
            expect(html).toBe('<p><span title="from $5 to $10">cheap</span></p>\n');
        });

        it('should leave dollar signs in a code span alone', () => {
            expect(render('Run `echo $HOME $PATH` now')).toBe('<p>Run <code>echo $HOME $PATH</code> now</p>\n');
        });

        it('should read math before emphasis', () => {
            const html = render('$a*b*c$');
            expect(html).not.toContain('<em>');
            expect(html).toContain('<annotation encoding="application/x-tex">a*b*c</annotation>');
        });

        it('should keep the braces and the percent sign of the LaTeX', () => {
            expect(render('$\\{a, b\\}$')).toContain('<annotation encoding="application/x-tex">\\{a, b\\}</annotation>');
            expect(render('$50\\%$')).toContain('<annotation encoding="application/x-tex">50\\%</annotation>');
        });

        it('should render math inside the text of a link and inside brackets', () => {
            // markdown-it reads ahead over a link label; a rule that does not move there stops the page
            expect(render('[see $x$ here](https://example.com)')).toContain('class="katex"');
            expect(render('[note: $x$ and $y$]')).toContain('class="katex"');
        });
    });

    describe('interaction with other plugins', () => {
        it('should work alongside mermaid plugin', () => {
            const md = new MarkdownIt({ html: true });
            md.use(mermaidPlugin);
            md.use(mathPlugin);

            const markdown = '```mermaid\ngraph TD\n    A --> B\n```\n\n```math\nE = mc^2\n```\n\nInline $x$';
            const html = md.render(markdown);

            expect(html).toContain('class="mermaid"');
            expect(html).toContain('katex');
        });
    });
});
