import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { WikilinkService } from '../src/WikilinkService.js';

/**
 * The wikilink parser feeds the index, decorations, rename and publishing, so what it returns
 * must always point at real text: each link is the exact `[[...]]` span at its position, a page
 * name written plainly in prose is found once, and the link segments cover a line without gaps
 * or overlaps.
 *
 * Fixed seed and run count. `WIKILINK_FUZZ_RUNS` and `WIKILINK_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.WIKILINK_FUZZ_SEED;
    return { numRuns: Number(process.env.WIKILINK_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const service = new WikilinkService();

/** Words with no brackets, including spaces, punctuation and non-Latin script. */
const plain = fc.string({ maxLength: 20, unit: fc.constantFrom('a', 'b', 'Z', ' ', '-', '.', '#', '|', '日', 'é', '1', ':') });
/** A line built from plain text, links, nested links and stray brackets. */
const line = fc.array(
    fc.oneof(
        plain,
        plain.map((name) => `[[${name}]]`),
        fc.tuple(plain, plain, plain).map(([a, b, c]) => `[[${a}[[${b}]]${c}]]`),
        fc.constantFrom('[', ']', '[[', ']]', '[]', ']['),
    ),
    { maxLength: 8 },
).map((parts) => parts.join(''));

describe('wikilink extraction', () => {
    it('returns only exact [[...]] spans of the input, at their positions', () => {
        fc.assert(
            fc.property(line, (text) => {
                for (const link of service.extractWikilinks(text, true)) {
                    expect(text.substring(link.startPositionInText, link.endPositionInText + 1)).toBe(link.linkText);
                    expect(link.linkText.startsWith('[[')).toBe(true);
                    expect(link.linkText.endsWith(']]')).toBe(true);
                    expect(link.pageName).toBe(link.linkText.slice(2, -2));
                }
            }),
            fuzz(3000),
        );
    });

    it('finds each plainly written link once, with its page name', () => {
        fc.assert(
            fc.property(fc.array(fc.tuple(plain, plain), { minLength: 1, maxLength: 5 }), plain, (pairs, tail) => {
                const names = pairs.map(([, name]) => name).filter((name) => name.length > 0);
                const text = pairs.map(([prose, name]) => (name ? `${prose}[[${name}]]` : prose)).join('') + tail;
                const found = service.extractWikilinks(text, false, false).map((link) => link.pageName);
                expect(found.sort()).toEqual([...names].sort());
            }),
            fuzz(2000),
        );
    });

    it('finds the outer and the inner link of a nested link', () => {
        fc.assert(
            fc.property(plain, plain.filter((s) => s.length > 0), plain, (a, b, c) => {
                const text = `[[${a}[[${b}]]${c}]]`;
                const names = service.extractWikilinks(text).map((link) => link.pageName);
                expect(names.sort()).toEqual([`${a}[[${b}]]${c}`, b].sort());
            }),
            fuzz(1000),
        );
    });

    it('gives a file name free of the characters file systems refuse', () => {
        fc.assert(
            fc.property(fc.string({ minLength: 1, maxLength: 30 }), (name) => {
                const [link] = service.extractWikilinks(`[[${name.replace(/[[\]]/g, '')}x]]`);
                expect(link?.pageFileName).not.toMatch(/[/?<>\\:*|"]/);
            }),
            fuzz(1000),
        );
    });

    it('splits a line into ordered segments that do not overlap and each lie inside their link', () => {
        fc.assert(
            fc.property(line, (text) => {
                const links = service.extractWikilinks(text, false, false);
                const segments = service.computeLinkSegments(links);
                for (let i = 0; i < segments.length; i++) {
                    const s = segments[i]!;
                    expect(s.endOffset).toBeGreaterThan(s.startOffset);
                    expect(s.startOffset).toBeGreaterThanOrEqual(s.wikilink.startPositionInText);
                    // Each character of the segment belongs to the innermost link there: no shorter link covers it
                    for (let at = s.startOffset; at < s.endOffset; at++) {
                        const covering = links.filter((l) => l.startPositionInText <= at && at <= l.endPositionInText);
                        expect(Math.min(...covering.map((l) => l.length))).toBe(s.wikilink.length);
                    }
                    expect(s.endOffset - 1).toBeLessThanOrEqual(s.wikilink.endPositionInText);
                    if (i > 0) expect(s.startOffset).toBeGreaterThanOrEqual(segments[i - 1]!.endOffset);
                }
                // Every character inside some link is inside exactly one segment
                for (const link of links) {
                    for (let at = link.startPositionInText; at <= link.endPositionInText; at++) {
                        expect(segments.filter((s) => s.startOffset <= at && at < s.endOffset)).toHaveLength(1);
                    }
                }
            }),
            fuzz(1500),
        );
    });
});
