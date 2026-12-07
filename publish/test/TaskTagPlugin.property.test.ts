import fc from 'fast-check';
import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { taskTagPlugin } from '../src/TaskTagPlugin.js';

/**
 * A task is a list item with a checkbox, and perhaps badges, in front of its text. The text
 * itself must come out exactly as it does in a list item that is not a task: escaped where a
 * plain item escapes it, with the same emphasis, code and links. Anything else lets a note that
 * mentions `<script>` put one in the published page.
 *
 * Fixed seed and run count. `TASKTAG_FUZZ_RUNS` and `TASKTAG_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.TASKTAG_FUZZ_SEED;
    return { numRuns: Number(process.env.TASKTAG_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const md = new MarkdownIt({ html: true });
md.use(taskTagPlugin);
const plain = new MarkdownIt({ html: true });

/** Text made of the pieces that decide what is HTML and what is text. */
const piece = fc.constantFrom(
    'word', ' ', 'a < b', '1 > 0', '&&', '&lt;script&gt;alert(1)&lt;/script&gt;', '\\<b\\>', '<b>raw</b>', '&amp;', '"quoted"', "it's",
    '*em*', '**strong**', '`code <i>`', '[link](https://example.com?a=1&b=2)', '#P1', '#W', '#tag', '[ ]', '[x]', '\\[', '日本',
);
const text = fc.array(piece, { minLength: 1, maxLength: 8 }).map((pieces) => pieces.join(' ')).filter((t) => t.trim().length > 0);
const checkbox = fc.constantFrom('[ ]', '[x]', '[X]');
const tags = fc.subarray(['#P1', '#P2', '#P3', '#W', '#D-2026-03-15', '#C-2026-03-16']);

/** The inside of the one list item a line renders to. */
function item(html: string): string {
    return /<li[^>]*>([\s\S]*)<\/li>/.exec(html)![1]!;
}

describe('taskTagPlugin', () => {
    it('renders the text of a task as a plain list item renders it', () => {
        fc.assert(
            fc.property(checkbox, text, (box, body) => {
                // Text that starts with a tag is a badge by design: start with a word
                const task = item(md.render(`- ${box} then ${body}`));
                const expected = item(plain.render(`- then ${body}`));
                expect(task.replace(/^<input type="checkbox"( checked)? disabled> /, '')).toBe(expected);
                expect(task).toMatch(/^<input type="checkbox"( checked)? disabled> /);
            }),
            fuzz(2000),
        );
    });

    it('renders the text after the badges as a plain list item renders it', () => {
        fc.assert(
            fc.property(checkbox, tags, text, (box, leading, body) => {
                const task = item(md.render(`- ${box} ${leading.join(' ')} then ${body}`));
                const withoutBadges = task
                    .replace(/^<input type="checkbox"( checked)? disabled> /, '')
                    .replace(/^(<span class="task-tag [a-z0-9-]+">[A-Za-z0-9 -]+<\/span> ?)*/, '');
                expect(withoutBadges).toBe(item(plain.render(`- then ${body}`)));
                expect((task.match(/class="task-tag/g) ?? []).length).toBe(leading.length);
            }),
            fuzz(1500),
        );
    });

    it('changes nothing in a list item or a paragraph that is not a task', () => {
        fc.assert(
            fc.property(text, fc.boolean(), (body, inList) => {
                const source = inList ? `- then ${body}` : `then ${body}`;
                expect(md.render(source)).toBe(plain.render(source));
                // Brackets at the start of a paragraph are not a checkbox
                expect(md.render(`[ ] ${body}`)).toBe(plain.render(`[ ] ${body}`));
            }),
            fuzz(1000),
        );
    });
});
