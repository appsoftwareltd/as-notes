import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { liftPostHeading } from '../src/postHeading.js';

const seed = Number(process.env.HEADING_FUZZ_SEED ?? 20261124);
const numRuns = Number(process.env.HEADING_FUZZ_RUNS ?? 300);
const h1s = (html: string) => (html.match(/<h1[\s>]/g) ?? []).length;

describe('liftPostHeading', () => {
    it('moves the heading a post starts with into the heading place, with its id', () => {
        expect(liftPostHeading('<h1 id="a-post">A <em>post</em></h1>\n<p>Text</p>', 'A post')).toEqual({
            heading: '<h1 id="a-post" class="post-title">A <em>post</em></h1>',
            body: '<p>Text</p>',
        });
    });

    it('makes a heading from the title when the post does not start with one', () => {
        expect(liftPostHeading('<p>Text</p>', 'A post')).toEqual({ heading: '<h1 class="post-title">A post</h1>', body: '<p>Text</p>' });
        // A level-1 heading further down is the writer's own
        expect(liftPostHeading('<p>Text</p><h1 id="b">B</h1>', 'A post').body).toBe('<p>Text</p><h1 id="b">B</h1>');
    });

    it('adds at most one heading and loses nothing of the body', () => {
        const piece = fc.constantFrom('<h1 id="x">One</h1>', '<h2 id="y">Two</h2>', '<p>Text</p>', '<pre>&lt;h1&gt;</pre>', '\n');
        fc.assert(
            fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => {
                const input = pieces.join('');
                const { heading, body } = liftPostHeading(input, 'Title');
                expect(h1s(heading)).toBe(1);
                expect(h1s(heading + body)).toBe(Math.max(1, input.trimStart().startsWith('<h1') ? h1s(input) : h1s(input) + 1));
                const text = (s: string) => s.replace(/\s+/g, '').replace(/class="post-title"/g, '').replace(/<h1idx?/g, '<h1id');
                const own = input.trimStart().startsWith('<h1');
                expect(text((own ? heading : '') + body)).toBe(text(input));
            }),
            { seed, numRuns },
        );
    });
});
