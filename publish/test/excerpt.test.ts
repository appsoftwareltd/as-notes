import { describe, expect, it } from 'vitest';
import { extractExcerpt } from '../src/excerpt.js';

describe('extractExcerpt', () => {
    it('gives the first text of a page without its markup', () => {
        const page = '# Title\n\n![picture](a.png) A *first* line with a [link](https://example.com), `code` and a [[Wiki Link]].\n\n- item one\n- item two\n\n```js\nconst hidden = 1;\n```\n\n<b>Bold</b> end.';
        expect(extractExcerpt(page)).toBe('A first line with a link,  and a Wiki Link. item one item two Bold end.');
    });

    it('cuts a long text at a word, and marks the cut', () => {
        const excerpt = extractExcerpt('word '.repeat(100));
        expect(excerpt.length).toBeLessThanOrEqual(201);
        expect(excerpt.endsWith('word…')).toBe(true);
    });

    it('is empty for a page of headings and code only', () => {
        expect(extractExcerpt('# Title\n\n```\ncode\n```\n')).toBe('');
    });

    it('skips a long code block at the start of the page', () => {
        expect(extractExcerpt('```\n' + 'x = 1\n'.repeat(10_000) + '```\n\nThe text after the code.')).toBe('The text after the code.');
    });

    it('reads a long page of brackets that never close in a time that does not grow with its square', () => {
        // 480 KB each. The patterns used to look ahead from every "<" and "[" to the end of the page:
        // half this size took 2.7 seconds.
        for (const piece of ['a < b ', 'a [b ', 'a ![b ', 'a [[b ']) {
            const started = performance.now();
            const excerpt = extractExcerpt(piece.repeat(80_000));
            expect(performance.now() - started, piece).toBeLessThan(1500);
            expect(excerpt.startsWith(piece.trim().replace('![', '![')), piece).toBe(true);
        }
    });
});
