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

    // Bug: two pages whose names differ only in characters slugify drops are written to the same
    // file, and the later one replaces the earlier in the published site. Any name with no ASCII
    // letter or digit slugs to "" and is written to ".html". Counterexamples: "日記" and "é";
    // "Notes!" and "Notes"; "C++" and "C".
    it.fails('writes different pages to different files', () => {
        fc.assert(
            fc.property(fc.uniqueArray(pageName, { minLength: 2, maxLength: 6, selector: (n) => n.toLowerCase() }), (names) => {
                const files = new FileResolver(names.map((n) => `${n}.md`)).listPages().map((p) => p.href);
                expect(new Set(files).size).toBe(names.length);
            }),
            fuzz(500),
        );
    });
});
