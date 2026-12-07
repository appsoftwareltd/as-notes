import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FileResolver, slugify } from '../src/FileResolver.js';

/**
 * Publishing writes each page to `slugify(name).html`, and wikilinks resolve to the same
 * names. A slug must be a safe file name, slugging must be stable, and two different pages
 * must never be written to the same file, or one silently replaces the other.
 *
 * Fixed seed and run count. `PUBLISH_FUZZ_RUNS` and `PUBLISH_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.PUBLISH_FUZZ_SEED;
    return { numRuns: Number(process.env.PUBLISH_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const pageName = fc.string({ minLength: 1, maxLength: 24, unit: fc.constantFrom('a', 'B', 'c', ' ', '_', '-', '1', '2', '.', '!', '+', '日', '記', 'é', 'ü') });

describe('slugify', () => {
    it('gives only lower-case letters, digits and single inner hyphens', () => {
        fc.assert(
            fc.property(fc.string(), (name) => {
                expect(slugify(name)).toMatch(/^([a-z0-9]+(-[a-z0-9]+)*)?$/);
            }),
            fuzz(3000),
        );
    });

    it('is stable: a slug slugs to itself', () => {
        fc.assert(
            fc.property(fc.string(), (name) => {
                expect(slugify(slugify(name))).toBe(slugify(name));
            }),
            fuzz(3000),
        );
    });

    it('resolves a wikilink to the page whatever case it is written in', () => {
        fc.assert(
            fc.property(fc.uniqueArray(pageName, { minLength: 1, maxLength: 6, selector: (n) => n.toLowerCase() }), fc.nat(), (names, pick) => {
                const resolver = new FileResolver(names.map((n) => `${n}.md`));
                const name = names[pick % names.length]!;
                expect(resolver.resolve(name.toUpperCase())).toBe(resolver.resolve(name));
                expect(resolver.getMissingTargets().size).toBe(0);
            }),
            fuzz(1000),
        );
    });

    it('writes different pages to different files', () => {
        fc.assert(
            fc.property(fc.uniqueArray(pageName, { minLength: 2, maxLength: 6, selector: (n) => n.toLowerCase() }), (names) => {
                const files = new FileResolver(names.map((n) => `${n}.md`)).listPages().map((p) => p.href);
                expect(new Set(files).size).toBe(names.length);
            }),
            fuzz(500),
        );
    });

    it('gives pages, second pages of a name and links to missing pages files of their own, with safe names that nothing else has', () => {
        // The files something else writes at the root: a static page, the generated home page
        const reserved = fc.subarray(['index', 'about', 'c', 'page']);
        fc.assert(
            fc.property(fc.array(pageName, { maxLength: 4 }), fc.array(pageName, { maxLength: 4 }), fc.boolean(), reserved, fc.array(fc.tuple(fc.nat(3), fc.constantFrom('a/', 'b/')), { maxLength: 3 }), (names, targets, withIndex, taken, twins) => {
                const listed = [...(withIndex ? ['index'] : []), ...names];
                const resolver = new FileResolver(listed.map((n) => `${n}.md`), new Set(), taken);
                const pages = resolver.listPages().map((p) => p.href);
                // A second file of a listed name, in another folder
                const seconds = listed.length === 0 ? [] : [...new Set(twins.map(([pick, folder]) => `${folder}${listed[pick % listed.length]!}`))]
                    .map((twin) => resolver.hrefForDuplicate(twin.slice(2), twin));
                targets.forEach((t) => resolver.resolve(t));
                const placeholders = [...resolver.getMissingTargets()].map((t) => resolver.resolve(t));
                const all = [...pages, ...seconds, ...placeholders];
                expect(new Set(all).size).toBe(all.length);
                for (const href of all) {
                    expect(href).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*\.html$/);
                    expect(taken).not.toContain(href.slice(0, -'.html'.length));
                }
                for (const t of targets) expect(all).toContain(resolver.resolve(t));
                // Asking again gives the same file
                expect(resolver.listPages().map((p) => p.href)).toEqual(pages);
            }),
            fuzz(1000),
        );
    });

    it('finds a page by its name in any case and with other separators, and not by its slug alone', () => {
        const resolver = new FileResolver(['C.md', '2026-03-01.md', 'Plant Foods.md', 'My_Page.md']);
        expect(resolver.find('c')).toBe('C');
        expect(resolver.find('2026_03_01')).toBe('2026-03-01');
        expect(resolver.find('my page')).toBe('My_Page');
        // The outer link of a nested link names the page without the inner brackets
        expect(resolver.find('[[Plant]] Foods')).toBe('Plant Foods');
        for (const other of ['C#', 'C++', 'C!', '(c)', 'Plant Foods?']) {
            expect(resolver.find(other), other).toBeUndefined();
            expect(resolver.resolve(other), other).not.toBe(resolver.resolve(other.replace(/[^a-z ]/gi, '')));
        }
        expect(resolver.getMissingTargets().size).toBe(5);
    });

    it('leads no link to a page whose name differs by more than case and separators', () => {
        const fold = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, '-').replace(/^-|-$/g, '');
        fc.assert(
            fc.property(fc.uniqueArray(pageName, { minLength: 1, maxLength: 5, selector: (n) => n.toLowerCase() }), pageName, (names, target) => {
                const resolver = new FileResolver(names.map((n) => `${n}.md`));
                const found = resolver.find(target);
                if (found !== undefined) expect(fold(found)).toBe(fold(target));
                // A name of separators only has nothing left to match by
                else if (fold(target) !== '') expect(names.map(fold)).not.toContain(fold(target));
            }),
            fuzz(2000),
        );
    });

    it('gives the same files whatever order the pages are read in', () => {
        fc.assert(
            fc.property(fc.uniqueArray(pageName, { minLength: 2, maxLength: 6, selector: (n) => n.toLowerCase() }).chain((names) => fc.tuple(fc.constant(names), fc.shuffledSubarray(names, { minLength: names.length }))), ([names, shuffled]) => {
                const files = (list: string[]) => new FileResolver(list.map((n) => `${n}.md`)).listPages().map((p) => `${p.name}=${p.href}`).sort();
                expect(files(shuffled)).toEqual(files(names));
            }),
            fuzz(500),
        );
    });

    it('keeps the plain slug for every name that nothing else slugs to', () => {
        fc.assert(
            fc.property(fc.uniqueArray(pageName, { minLength: 1, maxLength: 6, selector: (n) => n.toLowerCase() }), (names) => {
                const resolver = new FileResolver(names.map((n) => `${n}.md`));
                for (const name of names) {
                    const alone = slugify(name) && names.filter((n) => slugify(n) === slugify(name)).length === 1;
                    if (alone) expect(resolver.resolve(name)).toBe(`${slugify(name)}.html`);
                }
            }),
            fuzz(500),
        );
    });

    it('keeps index.html for the index page, and links no name without letters to another', () => {
        const resolver = new FileResolver(['Index!.md', '日記.md']);
        expect(resolver.resolve('Index!')).toMatch(/^index-[0-9a-f]{8}\.html$/);
        expect(resolver.resolve('é')).not.toBe(resolver.resolve('日記'));
        expect(new FileResolver(['Index.md']).resolve('index')).toBe('index.html');
    });

    it('gives the plain slug to the closest name, then to a public page', () => {
        const resolver = new FileResolver(['C++.md', 'C.md', 'Notes!.md', 'Notes?.md'], new Set(['Notes?', 'C++']));
        expect(resolver.resolve('C')).toBe('c.html');
        expect(resolver.resolve('C++')).toMatch(/^c-[0-9a-f]{8}\.html$/);
        expect(resolver.resolve('Notes?')).toBe('notes.html');
        expect(resolver.resolve('Notes!')).toMatch(/^notes-[0-9a-f]{8}\.html$/);
    });
});
