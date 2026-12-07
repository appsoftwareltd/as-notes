import fc from 'fast-check';
import * as fs from 'fs';
import MarkdownIt from 'markdown-it';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { discoverAssetRefs, encodePath, isLocalRef, rewriteAssetPaths } from '../src/assets.js';
import { discard, png, publishSite, type PublishedSite } from './publishSite.js';

/**
 * The images of a page are found in its HTML, copied, and their addresses rewritten. Whatever
 * a file is called, the address in the page must be one attribute that leads to the copy.
 *
 * Fixed seed and run count. `ASSETS_FUZZ_RUNS` and `ASSETS_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.ASSETS_FUZZ_SEED;
    return { numRuns: Number(process.env.ASSETS_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const unescape = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** The attributes of every img tag: names in order, and values as a browser reads them. */
function images(html: string): { names: string[]; src: string }[] {
    return [...html.matchAll(/<img\b([^>]*)>/g)].map(([, attributes]) => {
        const pairs = [...attributes!.matchAll(/\s([a-z-]+)(?:="([^"]*)")?/g)];
        return { names: pairs.map(([, name]) => name!), src: unescape(pairs.find(([, name]) => name === 'src')?.[2] ?? '') };
    });
}

describe('isLocalRef', () => {
    it('tells a file beside the page from an address elsewhere', () => {
        for (const local of ['pic.png', 'img/pic.png', '../pic.png', '/abs/pic.png', 'C:\\pics\\a.png', 'with space.png', '50%.png']) {
            expect(isLocalRef(local), local).toBe(true);
        }
        for (const elsewhere of ['https://example.com/a.png', 'HTTP://example.com/a.png', '//cdn.example.com/logo.png', 'data:image/png;base64,AAAA', 'mailto:a@example.com', '#top', '']) {
            expect(isLocalRef(elsewhere), elsewhere).toBe(false);
        }
    });
});

describe('asset references in a page', () => {
    let dir: string;
    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-assets-test-'));
        fs.mkdirSync(path.join(dir, 'notes', 'sub', 'img'), { recursive: true });
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
    const md = new MarkdownIt({ html: true });
    const link = (encoded: string) => encoded;

    it('reads a reference as markdown-it writes it, and writes the new address encoded and escaped', () => {
        const html = md.render('![one](a%26b.png) ![two](<my file.png>) <img src="50%.png" alt="x">');
        const refs = discoverAssetRefs(html, 'sub/Page.md', path.join(dir, 'notes'));
        expect(refs.map((ref) => ref.outputRelPath)).toEqual(['sub/a&b.png', 'sub/my file.png', 'sub/50%.png']);
        expect(rewriteAssetPaths(html, refs, link)).toBe(
            '<p><img src="sub/a%26b.png" alt="one"> <img src="sub/my%20file.png" alt="two"> <img src="sub/50%25.png" alt="x"></p>\n',
        );
    });

    it('keeps a quote in a reference inside the src attribute', () => {
        const html = md.render('![four](pic.png%22%20onerror=%22alert(1))');
        const rewritten = rewriteAssetPaths(html, discoverAssetRefs(html, 'Page.md', path.join(dir, 'notes')), link);
        expect(rewritten).toBe('<p><img src="pic.png%22%20onerror%3D%22alert(1)" alt="four"></p>\n');
        expect(images(rewritten)[0]!.names).toEqual(['src', 'alt']);
    });

    it('leaves addresses elsewhere as they are', () => {
        const html = md.render('![a](//cdn.example.com/logo.png) ![b](https://example.com/b.png) ![c](data:image/png;base64,AAAA)');
        expect(discoverAssetRefs(html, 'Page.md', path.join(dir, 'notes'))).toEqual([]);
    });

    it('keeps the query and the fragment of a reference, and reads a name that holds "#" when the file exists', () => {
        fs.writeFileSync(path.join(dir, 'notes', 'a#b.png'), 'x');
        const html = md.render('![a](pic.svg?v=2&w=3#icon) ![b](a%23b.png) <img src="a#b.png">');
        const refs = discoverAssetRefs(html, 'Page.md', path.join(dir, 'notes'));
        expect(refs.map((ref) => [ref.outputRelPath, ref.suffix])).toEqual([['pic.svg', '?v=2&w=3#icon'], ['a#b.png', ''], ['a#b.png', '']]);
        expect(rewriteAssetPaths(html, refs, link)).toBe('<p><img src="pic.svg?v=2&amp;w=3#icon" alt="a"> <img src="a%23b.png" alt="b"> <img src="a%23b.png"></p>\n');
    });

    it('rewrites each reference once, also when one new address is another reference', () => {
        const html = md.render('![a](x.png) ![b](sub/x.png)');
        const refs = discoverAssetRefs(html, 'sub/Page.md', path.join(dir, 'notes'));
        expect(rewriteAssetPaths(html, refs, link)).toBe('<p><img src="sub/x.png" alt="a"> <img src="sub/sub/x.png" alt="b"></p>\n');
    });

    it('leads every reference to the file it names, in one attribute, whatever the file is called', () => {
        // Characters a file name may hold on every system, and that an address or HTML reads as its own
        const name = fc
            .string({ minLength: 1, maxLength: 10, unit: fc.constantFrom('a', 'B', '1', ' ', '&', '#', '%', "'", '+', '=', ';', ',', '(', ')', '[', ']', '日', 'é', '~', '!', '@', '$', '-', '_') })
            .map((stem) => `${stem.trim() || 'x'}.png`);
        const folder = fc.constantFrom('', 'img/', '../');
        const written = fc.constantFrom('encoded', 'raw');
        fc.assert(
            fc.property(fc.array(fc.tuple(name, folder, written), { minLength: 1, maxLength: 4 }), fc.constantFrom('', '/base'), (files, baseUrl) => {
                const input = path.join(dir, 'notes');
                const source = files.map(([file, where, how], i) => {
                    fs.writeFileSync(path.join(input, 'sub', where, file), 'x');
                    // Raw HTML holds the name as it is; text that reads as an encoding is not written that way
                    // nor is a name that starts with "#", which a browser reads as a place in the page
                    const raw = how === 'raw' && !/%[0-9a-f]{2}/i.test(file) && !(where + file).startsWith('#');
                    return raw
                        ? `<img src="${(where + file).replace(/&/g, '&amp;')}" alt="i${i}" title="t">`
                        : `![i${i}](${encodePath(where + file).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)} "t")`;
                }).join(' and ');
                const html = md.render(source);
                const refs = discoverAssetRefs(html, 'sub/Page.md', input);
                const rewritten = rewriteAssetPaths(html, refs, (encoded) => (baseUrl ? `${baseUrl}/${encoded}` : encoded));

                expect(refs).toHaveLength(files.length);
                const before = images(html);
                const after = images(rewritten);
                expect(after.map((image) => image.names)).toEqual(before.map((image) => image.names));
                files.forEach(([file, where], i) => {
                    const expected = path.posix.normalize(`sub/${where}${file}`);
                    // The reference is the file on disk, and its place in the output is the same path
                    expect(refs[i]!.absSource).toBe(path.join(input, ...expected.split('/')));
                    expect(refs[i]!.outputRelPath).toBe(expected);
                    expect(fs.existsSync(refs[i]!.absSource)).toBe(true);
                    // The address in the page, as a browser decodes it, is that path
                    const address = after[i]!.src;
                    expect(address.startsWith(baseUrl ? `${baseUrl}/` : '')).toBe(true);
                    expect(decodeURIComponent(address.slice(baseUrl ? baseUrl.length + 1 : 0))).toBe(expected);
                    expect(address).not.toMatch(/[\s"<>#?]/);
                });
            }),
            fuzz(500),
        );
    });

    it('never throws and never adds an attribute, whatever a reference holds', () => {
        const reference = fc.string({ minLength: 1, maxLength: 12, unit: fc.constantFrom('a', '.', '/', '%', '2', '0', '"', "'", '&', '#', '?', '=', ' ', '<', '>', 'é', ':', '\\') });
        fc.assert(
            fc.property(fc.array(reference, { minLength: 1, maxLength: 3 }), (references) => {
                const source = references.map((ref, i) => `![i${i}](<${ref.replace(/[<>\\]/g, '')}>) <img alt="r${i}" src="${ref.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}">`).join('\n\n');
                const html = md.render(source);
                const refs = discoverAssetRefs(html, 'sub/Page.md', path.join(dir, 'notes'));
                const rewritten = rewriteAssetPaths(html, refs, link);
                expect(images(rewritten).map((image) => image.names)).toEqual(images(html).map((image) => image.names));
                expect(rewritten.replace(/src="[^"]*"/g, 'src')).toBe(html.replace(/src="[^"]*"/g, 'src'));
            }),
            fuzz(1000),
        );
    });
});

describe('assets of a published site', () => {
    let site: PublishedSite | undefined;
    afterEach(() => {
        if (site) discard(site);
        site = undefined;
    });

    it('copies files with awkward names, and does not stop for a name that is not an encoding', () => {
        site = publishSite({
            'sub/Page.md': '![one](a%26b.png) ![two](a%23b.png) <img src="50%.png" alt="x"> ![three](//cdn.example.com/logo.png) ![four](gone.png%22%20onerror=%22alert(1))\n',
            'sub/a&b.png': png(2, 2),
            'sub/a#b.png': png(2, 2),
            'sub/50%.png': png(2, 2),
        }, ['--default-public', '--default-assets', '--no-retina']);
        expect(site.status).toBe(0);
        const page = site.files.get('page.html')!;
        expect(page).toContain('<img src="sub/a%26b.png" alt="one">');
        expect(page).toContain('<img src="sub/a%23b.png" alt="two">');
        expect(page).toContain('<img src="sub/50%25.png" alt="x">');
        expect(page).toContain('<img src="//cdn.example.com/logo.png" alt="three">');
        expect(page).toContain('<img src="sub/gone.png%22%20onerror%3D%22alert(1)" alt="four">');
        expect([...site.files.keys()].filter((name) => name.endsWith('.png')).sort()).toEqual(['sub/50%.png', 'sub/a#b.png', 'sub/a&b.png']);
        expect(site.stdout).toContain('Referenced asset not found: gone.png%22%20onerror=%22alert(1)');
        expect(site.stdout).toContain('Copied 3 asset(s)');
    });

    it('copies the front matter image of a page, and shows it on the page and on the blog index', () => {
        site = publishSite({
            'posts/First.md': '---\ndate: 2026-01-02\nimage: img/cover one.png\n---\nText.\n',
            'posts/img/cover one.png': png(2, 2),
            'Second.md': '---\ndate: 2026-01-03\nimage: https://example.com/a.png\n---\nText.\n',
        }, ['--default-public', '--default-assets', '--layout', 'blog', '--base-url', '/blog']);
        expect(site.status).toBe(0);
        expect([...site.files.keys()]).toContain('posts/img/cover one.png');
        expect(site.files.get('first.html')).toContain('<img class="page-image" src="/blog/posts/img/cover%20one.png" alt="First">');
        expect(site.files.get('index.html')).toContain('<img src="/blog/posts/img/cover%20one.png" alt="First">');
        // An address elsewhere is not given the base URL
        expect(site.files.get('index.html')).toContain('<img src="https://example.com/a.png" alt="Second">');
        expect(site.files.get('second.html')).toContain('<img class="page-image" src="https://example.com/a.png" alt="Second">');
    });

    it('leaves a front matter image as written when assets are off for the page', () => {
        site = publishSite({ 'First.md': '---\ndate: 2026-01-02\nimage: img/cover.png\n---\nText.\n', 'img/cover.png': png(2, 2) }, ['--default-public', '--layout', 'blog']);
        expect(site.status).toBe(0);
        expect(site.files.get('first.html')).toContain('<img class="page-image" src="img/cover.png" alt="First">');
        expect([...site.files.keys()].filter((name) => name.endsWith('.png'))).toEqual([]);
    });

    it('gives two files that would be copied to one path a path each', () => {
        site = publishSite({ 'Page.md': '![a](img/a.png) ![b](IMG/A.png)\n', 'img/a.png': 'LOWER', 'IMG/A.png': 'UPPER' }, ['--default-public', '--default-assets', '--no-retina']);
        expect(site.status).toBe(0);
        const page = site.files.get('page.html')!;
        const [first, second] = [...page.matchAll(/<img src="([^"]*)"/g)].map(([, src]) => src!);
        expect(first).toBe('img/a.png');
        expect(second).toMatch(/^IMG\/A-[0-9a-f]{8}\.png$/);
        expect(site.files.get(first!)).toBe('LOWER');
        expect(site.files.get(second!)).toBe('UPPER');
    });
});
