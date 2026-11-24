import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { fillTemplate } from '../src/fillTemplate.js';

const seed = Number(process.env.TEMPLATE_FUZZ_SEED ?? 20261124);
const numRuns = Number(process.env.TEMPLATE_FUZZ_RUNS ?? 300);

describe('fillTemplate', () => {
    it('inserts every value as it is, whatever it contains', () => {
        const value = fc.array(fc.constantFrom('$&', '$1', '$$', "$'", '{{toc}}', '{{content}}', '{{title}}', 'x', '<p>')).map((p) => p.join(''));
        fc.assert(
            fc.property(value, value, value, (title, content, toc) => {
                expect(fillTemplate('a{{title}}b{{toc}}c{{content}}d{{other}}', { title, content, toc })).toBe(`a${title}b${toc}c${content}d{{other}}`);
            }),
            { seed, numRuns },
        );
    });

    it('a published page shows the tokens and dollar patterns it contains, and its title once', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-template-test-'));
        try {
            const input = path.join(dir, 'in');
            fs.mkdirSync(input);
            fs.writeFileSync(path.join(input, 'Sample.md'), '---\npublic: true\ntitle: Sample\ndescription: "costs $& more"\n---\n# Sample\n\n`{{toc}}` `{{footer}}` `{{base-url}}` `{{date}}` and `$&` `$1`\n\n## Part\n');
            fs.writeFileSync(path.join(input, 'Header.md'), '---\npublic: true\n---\nNo heading\n');
            const run = (layout: string) =>
                execFileSync('node', [path.resolve(__dirname, '..', 'dist', 'convert.js'), '--input', input, '--output', path.join(dir, layout), '--layout', layout, '--base-url', '/base']);
            run('blog');
            const html = fs.readFileSync(path.join(dir, 'blog', 'sample.html'), 'utf-8');
            expect(html).toContain('<code>{{toc}}</code> <code>{{footer}}</code> <code>{{base-url}}</code> <code>{{date}}</code> and <code>$&amp;</code> <code>$1</code>');
            expect(html).toContain('costs $&amp; more');
            expect(html.match(/<h1/g)).toHaveLength(1);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
