import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI = path.resolve(__dirname, '..', 'dist', 'convert.js');

/** Pages whose names slugify to the same text are all published, with working links. */
describe('pages with the same slug', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-slug-test-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    function publish(pages: Record<string, string>): Map<string, string> {
        const input = path.join(dir, 'in');
        const output = path.join(dir, 'out');
        fs.mkdirSync(input);
        for (const [name, body] of Object.entries(pages)) fs.writeFileSync(path.join(input, `${name}.md`), body);
        execFileSync('node', [CLI, '--input', input, '--output', output, '--default-public'], { encoding: 'utf-8', timeout: 15000 });
        return new Map(fs.readdirSync(output).filter((f) => f.endsWith('.html')).map((f) => [f, fs.readFileSync(path.join(output, f), 'utf-8')]));
    }
    const fileWith = (files: Map<string, string>, text: string) => [...files].filter(([, html]) => html.includes(text)).map(([f]) => f);

    it('writes each page to its own file and links to it', () => {
        const files = publish({
            index: '[[C]] [[C++]] [[日記]] [[é]]',
            C: 'The text of page one.',
            'C++': 'The text of page two.',
            '日記': 'The text of page three.',
            'é': 'The text of page four.',
        });
        expect(fileWith(files, 'The text of page one.')).toEqual(['c.html']);
        for (const text of ['The text of page two.', 'The text of page three.', 'The text of page four.']) {
            const [file] = fileWith(files, text);
            expect(file).toMatch(/^[a-z0-9-]+\.html$/);
            expect(files.get('index.html')).toContain(`href="${file}"`);
        }
    });

    it('keeps a home page named Index, whatever its case', () => {
        const files = publish({ Index: 'The text of the home page.', Other: 'x' });
        expect(fileWith(files, 'The text of the home page.')).toEqual(['index.html']);
    });
});
