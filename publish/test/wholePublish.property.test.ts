import fc from 'fast-check';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { discard, png, publishSite, type PublishedSite } from './publishSite.js';

/**
 * Whole sites of made-up notes, published as a person publishes them, with two rules that must
 * hold for every site:
 *
 * - Links: every `href` and `src` of every page, read from the folder of the page it is in,
 *   names a file that was written (and a heading that is there, when it names one), and every
 *   source has a file of its own.
 * - Privacy: nothing of a page that is private or a draft is in any file of the site.
 *
 * Each run starts the publisher once, so the run counts are small.
 * Fixed seed and run count. `SITE_FUZZ_RUNS` and `SITE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.SITE_FUZZ_SEED;
    return { numRuns: Number(process.env.SITE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

/** Names that share slugs, differ in case or separators, hold no ASCII letter, or are special to the publisher. */
const NAMES = ['Alpha', 'alpha beta', 'Alpha_Beta', 'C', 'C++', 'C#', '日記', 'é', 'Index', 'About', 'Nav', 'A & B', "It's here", 'x.y', 'Topic', 'Page 2'];
const name = fc.constantFrom(...NAMES);
const folder = fc.constantFrom('', '', 'a/', 'b/c/');
const staticFolder = fc.constantFrom('', '', 'legal/', 'legal/deep/');
const IMAGES = ['pic.png', 'my pic.png', 'a&b.png', 'a#b.png', '50%.png', 'é.png'];

/** A part of a page's text. `link` parts name a page, which may or may not exist. */
const part = fc.oneof(
    fc.constantFrom('Plain words.', '## Part', '## Part', '### A & B "q"', '## 日本語', '- [ ] a task', '`[[not a link]]`', 'Text with $x^2$ math.'),
    name.map((target) => `See [[${target}]].`),
    fc.constantFrom('See [[index]].', 'See [[Missing Page]].', 'See [[alpha]] and [[ALPHA_BETA]].'),
    fc.tuple(name, name).map(([outer, inner]) => `See [[${outer} [[${inner}]] tail]].`),
    fc.constantFrom(...IMAGES).map((image) => ({ image })),
);
const body = fc.array(part, { maxLength: 6 });

interface Sketch {
    folder: string;
    name: string;
    parts: (string | { image: string })[];
    title?: string;
}
const sketch = (folders: fc.Arbitrary<string>): fc.Arbitrary<Sketch> =>
    fc.record({ folder: folders, name, parts: body, title: fc.option(fc.constantFrom('A Title', 'Notes on [[Topic]]', 'Open [[bracket', 'A & B'), { nil: undefined }) });

/** One page for each path, taking paths that differ only in case as one (as the file systems of macOS and Windows do). */
function distinct(sketches: Sketch[]): Sketch[] {
    const seen = new Set<string>();
    return sketches.filter((s) => {
        const key = (s.folder + s.name).toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** Nav.md at the root of the notes is the navigation, not a page. The nav option of the link property writes one. */
const isPage = (s: Sketch) => !(s.folder === '' && s.name === 'Nav');

/** The files of the pages: each page's markdown, and beside it the images it shows. */
function filesOf(sketches: Sketch[], root: string, mark: (index: number) => string, frontMatter: (s: Sketch, index: number) => string[] = () => []): Record<string, string | Buffer> {
    const files: Record<string, string | Buffer> = {};
    sketches.forEach((s, i) => {
        const lines = s.parts.map((p) => (typeof p === 'string' ? p : `![shown](${encodeURIComponent(p.image)})`));
        for (const p of s.parts) {
            if (typeof p !== 'string') files[`${root}${s.folder}${p.image}`] = png(2, 2);
        }
        const meta = [...(s.title ? [`title: ${s.title}`] : []), ...frontMatter(s, i)];
        files[`${root}${s.folder}${s.name}.md`] = (meta.length ? `---\n${meta.join('\n')}\n---\n` : '') + `${mark(i)}\n\n${lines.join('\n\n')}\n`;
    });
    return files;
}

const unescape = (text: string) => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Every address of a page that should lead somewhere in the site, with what is wrong with it, if anything. */
function brokenLinks(site: PublishedSite, baseUrl: string): string[] {
    const broken: string[] = [];
    const ids = (html: string) => new Set([...html.matchAll(/\sid="([^"]*)"/g)].map(([, id]) => unescape(id!)));
    for (const [file, html] of site.files) {
        if (!file.endsWith('.html')) continue;
        for (const [, attribute, value] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
            const address = unescape(value!);
            if (/^([a-z][a-z0-9+.-]+:|\/\/)/i.test(address)) continue;
            const [beforeFragment, fragment] = address.split('#', 2) as [string, string | undefined];
            let target = file;
            if (beforeFragment !== '') {
                const pathPart = beforeFragment.split('?')[0]!;
                let resolved: string;
                if (baseUrl && pathPart.startsWith(`${baseUrl}/`)) {
                    resolved = pathPart.slice(baseUrl.length + 1);
                } else if (pathPart.startsWith('/')) {
                    broken.push(`${file}: ${attribute}="${address}" starts at the root of the host, outside the base URL`);
                    continue;
                } else {
                    resolved = path.posix.join(path.posix.dirname(file), pathPart);
                }
                target = path.posix.normalize(resolved.split('/').map(decodeURIComponent).join('/'));
                if (!site.files.has(target)) {
                    broken.push(`${file}: ${attribute}="${address}" leads to ${target}, which was not written`);
                    continue;
                }
            }
            if (fragment !== undefined && fragment !== '' && !ids(site.files.get(target)!).has(decodeURIComponent(fragment))) {
                broken.push(`${file}: ${attribute}="${address}" names a heading that ${target} does not have`);
            }
        }
    }
    for (const xml of ['sitemap.xml', 'feed.xml']) {
        for (const [, tag, value] of (site.files.get(xml) ?? '').matchAll(/<(loc|link)>([^<]*)<\/\1>/g)) {
            const address = unescape(value!);
            if (tag === 'link' && (address === '/' || address === baseUrl)) continue;
            const target = decodeURIComponent(baseUrl && address.startsWith(`${baseUrl}/`) ? address.slice(baseUrl.length + 1) : address);
            if (!site.files.has(target)) broken.push(`${xml}: <${tag}>${address} leads to ${target}, which was not written`);
        }
    }
    return broken;
}

describe('a whole site', () => {
    it('has links that all lead somewhere, and a file for each source', () => {
        const options = fc.record({
            baseUrl: fc.constantFrom('', '/base'),
            layout: fc.constantFrom('docs', 'blog'),
            theme: fc.boolean(),
            nav: fc.option(fc.array(name, { minLength: 1, maxLength: 3 }), { nil: undefined }),
            raw: fc.subarray(['robots.txt', 'about.html', 'legal/terms.html', 'img/logo.png']),
        });
        fc.assert(
            fc.property(fc.array(sketch(folder), { minLength: 1, maxLength: 6 }), fc.array(sketch(staticFolder), { maxLength: 3 }), options, (noteSketches, staticSketches, opts) => {
                const notes = distinct(noteSketches).filter(isPage);
                const statics = distinct(staticSketches);
                fc.pre(notes.length > 0);
                const files = {
                    ...filesOf(notes, '', (i) => `<!--NOTE${i}-->`),
                    ...filesOf(statics, 'static/', (i) => `<!--STATIC${i}-->`),
                    ...Object.fromEntries(opts.raw.map((file) => [`static/${file}`, `RAW:${file}`])),
                    ...(opts.nav ? { 'nav.md': opts.nav.map((target) => `- [[${target}]]`).join('\n') + '\n' } : {}),
                };
                const args = ['--default-public', '--default-assets', '--layout', opts.layout, ...(opts.theme ? ['--theme', 'default'] : []), ...(opts.baseUrl ? ['--base-url', opts.baseUrl] : [])];
                const site = publishSite(files, args);
                try {
                    expect(site.stderr).not.toContain('stopped');
                    expect(site.status).toBe(0);
                    expect(brokenLinks(site, opts.baseUrl)).toEqual([]);

                    // Each source is in exactly one page, and no page holds two sources
                    const marks = [...notes.map((_, i) => `<!--NOTE${i}-->`), ...statics.map((_, i) => `<!--STATIC${i}-->`)];
                    const pages = [...site.files].filter(([file]) => file.endsWith('.html'));
                    for (const mark of marks) {
                        expect(pages.filter(([, html]) => html.includes(mark)).map(([file]) => file), mark).toHaveLength(1);
                    }
                    for (const [file, html] of pages) {
                        const held = marks.filter((mark) => html.includes(mark));
                        expect(held.length, file).toBeLessThanOrEqual(1);
                        // A page with no source is the generated home page, a placeholder, or a file copied as it is
                        if (held.length === 0) {
                            expect(file === 'index.html' || html.includes('class="missing-page"') || html.startsWith('RAW:'), file).toBe(true);
                        }
                    }
                    // Each file of the static directory is copied once, as it is
                    for (const file of opts.raw) {
                        expect([...site.files].filter(([, content]) => content === `RAW:${file}`), file).toHaveLength(1);
                    }
                    // A static page is at the path its place in the static directory gives it, unless another static file has it
                    statics.forEach((s, i) => {
                        const [[file]] = pages.filter(([, html]) => html.includes(`<!--STATIC${i}-->`)) as [[string, string]];
                        expect(path.posix.dirname(file) + '/', file).toBe(s.folder || './');
                    });
                } finally {
                    discard(site);
                }
            }),
            fuzz(60),
        );
    }, 120_000);

    it('holds nothing of a page that is private or a draft', () => {
        const FALSE = ['false', 'False', 'FALSE', 'no', 'off', '"false"', "'no'", 'false # keep private', '"false"  # for now', 'n'];
        const TRUE = ['true', 'True', 'yes', 'on', '"true"', "'yes'", 'true # not ready', 'y'];
        const visibility = fc.oneof(
            fc.constantFrom(...FALSE).map((spelling) => ({ lines: [`public: ${spelling}`], isPublic: false as boolean | undefined, draft: false })),
            fc.constantFrom(...TRUE).map((spelling) => ({ lines: [`public: ${spelling}`], isPublic: true as boolean | undefined, draft: false })),
            fc.tuple(fc.constantFrom(...TRUE), fc.boolean()).map(([spelling, alsoPublic]) => ({ lines: [`draft: ${spelling}`, ...(alsoPublic ? ['public: true'] : [])], isPublic: alsoPublic ? true : undefined as boolean | undefined, draft: true })),
            fc.constantFrom(...FALSE).map((spelling) => ({ lines: [`draft: ${spelling}`], isPublic: undefined as boolean | undefined, draft: false })),
            fc.constant({ lines: [] as string[], isPublic: undefined as boolean | undefined, draft: false }),
        );
        const options = fc.record({
            defaultPublic: fc.boolean(),
            includeDrafts: fc.boolean(),
            indented: fc.boolean(),
            baseUrl: fc.constantFrom('', '/base'),
            layout: fc.constantFrom('docs', 'blog'),
        });
        const withVisibility = (folders: fc.Arbitrary<string>) => fc.array(fc.tuple(sketch(folders), visibility), { maxLength: 6 });
        fc.assert(
            fc.property(withVisibility(folder), withVisibility(staticFolder), options, (notePairs, staticPairs, opts) => {
                const keep = <T>(pairs: [Sketch, T][]): [Sketch, T][] => {
                    const kept = distinct(pairs.map(([s]) => s));
                    return pairs.filter(([s]) => kept.includes(s));
                };
                const notes = keep(notePairs).filter(([s]) => isPage(s));
                const statics = keep(staticPairs);
                fc.pre(notes.length > 0);
                const pad = opts.indented ? ' ' : '';
                // Every page says who it is in its title, description, author and text
                const pagesOf = (kind: string, pairs: [Sketch, { lines: string[] }][], root: string) =>
                    filesOf(pairs.map(([s]) => ({ ...s, title: undefined })), root, (i) => `${kind}${i}-BODY`, (_s, i) =>
                        [`title: ${kind}${i}-TITLE`, `description: ${kind}${i}-DESCRIPTION`, `author: ${kind}${i}-AUTHOR`, 'date: 2026-01-02', ...pairs[i]![1].lines].map((line) => pad + line));
                const files = { ...pagesOf('NOTE', notes, ''), ...pagesOf('STATIC', statics, 'static/') };
                const args = [...(opts.defaultPublic ? ['--default-public'] : []), ...(opts.includeDrafts ? ['--include-drafts'] : []), '--default-assets', '--layout', opts.layout, ...(opts.baseUrl ? ['--base-url', opts.baseUrl] : [])];
                const site = publishSite(files, args, { 'old.html': 'the site published before' });
                try {
                    const shown = (v: { isPublic: boolean | undefined; draft: boolean }, byDefault: boolean) => !(v.draft && !opts.includeDrafts) && (v.isPublic ?? byDefault);
                    const noteShown = notes.map(([, v]) => shown(v, opts.defaultPublic));
                    // A static page is published unless it says it is private or a draft
                    const staticShown = statics.map(([, v]) => shown(v, true));
                    const everything = [...site.files.values()].join('\n');
                    const texts = (kind: string, i: number) => ['BODY', 'TITLE', 'DESCRIPTION', 'AUTHOR'].map((what) => `${kind}${i}-${what}`);

                    expect(site.stderr).not.toContain('stopped');
                    if (!noteShown.includes(true)) {
                        // Nothing to publish: the run says so and the output folder is as it was
                        expect(site.status).toBe(1);
                        expect(site.stderr).toContain('No public pages found');
                        expect([...site.files]).toEqual([['old.html', 'the site published before']]);
                        return;
                    }
                    expect(site.status).toBe(0);
                    const check = (kind: string, visible: boolean[]) => visible.forEach((isShown, i) => {
                        if (isShown) {
                            expect([...site.files].filter(([file, html]) => file.endsWith('.html') && html.includes(`<p>${kind}${i}-BODY</p>`)), `${kind}${i}`).toHaveLength(1);
                        } else {
                            for (const text of texts(kind, i)) expect(everything.includes(text), text).toBe(false);
                            // Nor does the log quote the page
                            expect(site.stdout + site.stderr).not.toContain(`${kind}${i}-BODY`);
                        }
                    });
                    check('NOTE', noteShown);
                    check('STATIC', staticShown);
                } finally {
                    discard(site);
                }
            }),
            fuzz(80),
        );
    }, 120_000);
});
