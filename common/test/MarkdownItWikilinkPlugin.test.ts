import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { wikilinkPlugin, stripBrackets } from '../src/MarkdownItWikilinkPlugin.js';
import { WikilinkService } from '../src/WikilinkService.js';

function markdown(): MarkdownIt {
    const md = new MarkdownIt({ html: true });
    wikilinkPlugin(md, { wikilinkService: new WikilinkService(), resolver: (name) => `page:${name}` });
    return md;
}
const render = (text: string) => markdown().render(text).trim();
const link = (name: string, text = name) => `<a href="page:${name}" class="wikilink">${text}</a>`;

describe('wikilinkPlugin', () => {
    it('makes a link of a wikilink in a line of text', () => {
        expect(render('Read [[Sample Page]] today.')).toBe(`<p>Read ${link('Sample Page')} today.</p>`);
    });

    it('makes a link for each part of a nested wikilink', () => {
        expect(render('[[Outer [[Inner]] text]]')).toBe(
            `<p>${link('Outer [[Inner]] text', 'Outer ')}${link('Inner')}${link('Outer [[Inner]] text', ' text')}</p>`,
        );
    });

    it('leaves the markdown inside a wikilink as it is written', () => {
        expect(render('[[Page **Name**]]')).toBe(`<p>${link('Page __Name__', 'Page **Name**')}</p>`);
    });

    it('gives the resolver the file name, with the characters a file name cannot hold replaced', () => {
        expect(render('[[What: now?]]')).toBe(`<p>${link('What_ now_', 'What: now?')}</p>`);
    });

    it('passes the render environment to the resolver', () => {
        const md = new MarkdownIt();
        const seen: unknown[] = [];
        wikilinkPlugin(md, { wikilinkService: new WikilinkService(), resolver: (name, env) => { seen.push(env.currentDocument); return name; } });
        md.render('[[Sample]]', { currentDocument: 'notes/Today.md' });
        expect(seen).toEqual(['notes/Today.md']);
    });

    it('leaves brackets that never close as text', () => {
        expect(render('An [[unclosed link')).toBe('<p>An [[unclosed link</p>');
        expect(render('Empty [[]] brackets')).toBe('<p>Empty [[]] brackets</p>');
    });

    // markdown-it reads ahead over the label of a link or an image, asking each rule to skip its
    // token without output. A rule that says yes and stays where it is makes markdown-it throw.
    describe('inside square brackets', () => {
        it('makes a link of a wikilink inside brackets that are not a link', () => {
            expect(render('Read this [see also [[Sample]]] today.')).toBe(`<p>Read this [see also ${link('Sample')}] today.</p>`);
        });

        it('makes a link of a wikilink after an unclosed bracket', () => {
            expect(render('array[i and [[Sample]] here')).toBe(`<p>array[i and ${link('Sample')} here</p>`);
        });

        it('keeps a wikilink in the text of an image as its alt text', () => {
            expect(render('![diagram of [[Sample]]](pic.png)')).toBe('<p><img src="pic.png" alt="diagram of Sample"></p>');
        });

        it('renders a wikilink in the text of a markdown link', () => {
            const html = render('[text [[Sample]] more](http://example.com)');
            expect(html).toContain('Sample');
            expect(html).toContain('text ');
            expect(html).toContain(' more');
        });

        it('renders two opening brackets before a wikilink that closes once', () => {
            expect(render('[[[[Sample]]')).toContain('Sample');
        });
    });

    it('makes no link inside a code span or a code block', () => {
        expect(render('Type `[[Sample]]` to link.')).toBe('<p>Type <code>[[Sample]]</code> to link.</p>');
        expect(render('```\n[[Sample]]\n```')).toBe('<pre><code>[[Sample]]\n</code></pre>');
        expect(render('    [[Sample]]')).toBe('<pre><code>[[Sample]]\n</code></pre>');
    });

    it('reads a long run of unclosed brackets in a time that grows with its length', () => {
        // 160 KB. Each [[ used to be scanned to the end of the text: this size took over ten seconds.
        const text = '[[a '.repeat(40_000);
        const started = performance.now();
        const html = markdown().renderInline(text);
        expect(performance.now() - started).toBeLessThan(3000);
        expect(html).toBe(text);
    });
});

describe('stripBrackets', () => {
    it('removes the bracket pairs at both ends and keeps those inside', () => {
        expect(stripBrackets('[[My Page]]')).toBe('My Page');
        expect(stripBrackets('[[Outer ')).toBe('Outer ');
        expect(stripBrackets(' text]]')).toBe(' text');
        expect(stripBrackets('[[[[Deep]]]]')).toBe('Deep');
        expect(stripBrackets('a [[b]] c')).toBe('a [[b]] c');
    });
});
