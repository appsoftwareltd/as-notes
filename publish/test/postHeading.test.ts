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

describe('liftPostHeading: comments and classes', () => {
    it('lifts a heading that follows a comment, and keeps the comment', () => {
        expect(liftPostHeading('<!-- note -->\n<h1 id="t">T</h1>\n<p>Text</p>', 'T')).toEqual({
            heading: '<h1 id="t" class="post-title">T</h1>',
            body: '<!-- note -->\n<p>Text</p>',
        });
        expect(liftPostHeading('\n<!-- a --> <!-- b -->\n\n<h1>T</h1><p>Text</p>', 'T').body).toBe('<!-- a --> <!-- b -->\n\n<p>Text</p>');
    });

    it('adds its class to the class a heading has', () => {
        expect(liftPostHeading('<h1 class="x" id="a">T</h1>', 'T').heading).toBe('<h1 class="x post-title" id="a">T</h1>');
        expect(liftPostHeading("<h1 id=a class='x y'>T</h1>", 'T').heading).toBe('<h1 id=a class="x y post-title">T</h1>');
        expect(liftPostHeading('<h1 class=x>T</h1>', 'T').heading).toBe('<h1 class="x post-title">T</h1>');
        expect(liftPostHeading('<h1 class>T</h1>', 'T').heading).toBe('<h1 class="post-title">T</h1>');
        // An attribute whose value mentions a class is not one
        expect(liftPostHeading('<h1 title="a class=b">T</h1>', 'T').heading).toBe('<h1 title="a class=b" class="post-title">T</h1>');
    });

    it('leaves a comment that never closes, and what follows it, in the body', () => {
        const body = '<!-- open\n<h1>T</h1>';
        expect(liftPostHeading(body, 'Title')).toEqual({ heading: '<h1 class="post-title">Title</h1>', body });
    });

    it('gives one heading with one class attribute, whatever comes before it', () => {
        const lead = fc.array(fc.constantFrom(' ', '\n', '<!-- note -->', '<!---->', '<!-- <h1>not this</h1> -->', '\t'), { maxLength: 6 }).map((parts) => parts.join(''));
        const attributes = fc
            .tuple(fc.constantFrom('', ' id="a"'), fc.constantFrom('', ' class="x"', " class='y z'", ' class=x', ' class'), fc.constantFrom('', ' data-k="v"', ' title="a class=b"'))
            .chain((parts) => fc.shuffledSubarray(parts, { minLength: parts.length }))
            .map((parts) => parts.join(''));
        const rest = fc.constantFrom('', '<p>Text</p>', '\n<h2 id="s">S</h2>\n<p>Text</p>');
        fc.assert(
            fc.property(lead, attributes, rest, fc.boolean(), (before, attrs, after, hasHeading) => {
                const input = before + (hasHeading ? `<h1${attrs}>Own</h1>\n` : '') + after;
                const { heading, body } = liftPostHeading(input, 'Title');
                expect(heading.match(/^<h1(\s[^>]*)?>(Own|Title)<\/h1>$/)).not.toBeNull();
                expect(heading.includes('>Own<')).toBe(hasHeading);
                // One class attribute, which holds post-title
                const classes = heading.replace(/title="[^"]*"/, '').match(/\sclass[\s=>]/g) ?? [];
                expect(classes).toHaveLength(1);
                expect(heading).toMatch(/\sclass="([^"]* )?post-title"/);
                // No level-1 heading is left in the body outside a comment, and the comments are all there
                expect(body.replace(/<!--[\s\S]*?-->/g, '')).not.toContain('<h1');
                expect(body.match(/<!--[\s\S]*?-->/g) ?? []).toEqual(input.match(/<!--[\s\S]*?-->/g) ?? []);
                expect(body.endsWith(after)).toBe(true);
            }),
            { seed, numRuns },
        );
    });
});
