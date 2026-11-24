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

    it('gives links to missing pages files of their own, and every file a safe name', () => {
        fc.assert(
            fc.property(fc.array(pageName, { maxLength: 4 }), fc.array(pageName, { maxLength: 4 }), (names, targets) => {
                const resolver = new FileResolver(['index.md', ...names.map((n) => `${n}.md`)]);
                const pages = resolver.listPages().map((p) => p.href);
                targets.forEach((t) => resolver.resolve(t));
                const placeholders = [...resolver.getMissingTargets()].map((t) => resolver.resolve(t));
                const all = [...pages, ...placeholders];
                expect(new Set(all).size).toBe(all.length);
                for (const href of all) expect(href).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*\.html$/);
                for (const t of targets) expect(all).toContain(resolver.resolve(t));
            }),
            fuzz(1000),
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
