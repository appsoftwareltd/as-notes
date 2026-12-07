import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mapNormalizedToOriginal } from '../inline-editor/position-mapping';

/**
 * Mapping a position in the text the parser reads (LF only) to the document's own text, which
 * may have CRLF line endings. The table that answers it is checked against the walk through
 * the text it replaced, and against what the mapping is for: the same slice in both texts.
 *
 * Fixed seed and run count. `MAPPING_FUZZ_RUNS` and `MAPPING_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.MAPPING_FUZZ_SEED;
    return { numRuns: Number(process.env.MAPPING_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

/** The mapping as it was first written: a walk from the start of the text for each position. */
function byWalking(normalizedPos: number, originalText: string): number {
    if (!originalText.includes('\r\n')) { return normalizedPos; }
    let normalizedIndex = 0;
    for (let i = 0; i < originalText.length; i++) {
        if (originalText[i] === '\r' && originalText[i + 1] === '\n') {
            if (normalizedIndex === normalizedPos) { return i; }
            normalizedIndex++;
            i++;
        } else {
            if (normalizedIndex === normalizedPos) { return i; }
            normalizedIndex++;
        }
    }
    return originalText.length;
}

const piece = fc.constantFrom('a', 'bc', ' ', '\r\n', '\n', '\r', '\r\r\n', '\n\r', '**x**', '日本', '');
const text = fc.array(piece, { maxLength: 30 }).map((pieces) => pieces.join(''));

describe('mapNormalizedToOriginal', () => {
    it('gives what a walk through the text gives, for every position', () => {
        fc.assert(
            fc.property(text, (original) => {
                const normalizedLength = original.replace(/\r\n/g, '\n').length;
                for (let pos = 0; pos <= normalizedLength + 2; pos++) {
                    expect(mapNormalizedToOriginal(pos, original), `position ${pos}`).toBe(byWalking(pos, original));
                }
            }),
            fuzz(2000),
        );
    });

    it('never goes back, stays inside the text, and maps a range to the same text', () => {
        fc.assert(
            fc.property(text, fc.nat(), fc.nat(), (original, a, b) => {
                const normalized = original.replace(/\r\n/g, '\n');
                let previous = -1;
                for (let pos = 0; pos <= normalized.length; pos++) {
                    const mapped = mapNormalizedToOriginal(pos, original);
                    expect(mapped).toBeGreaterThanOrEqual(previous);
                    expect(mapped).toBeLessThanOrEqual(original.length);
                    previous = mapped;
                }
                const [start, end] = [a % (normalized.length + 1), b % (normalized.length + 1)].sort((x, y) => x - y);
                const slice = original.slice(mapNormalizedToOriginal(start, original), mapNormalizedToOriginal(end, original));
                expect(slice.replace(/\r\n/g, '\n')).toBe(normalized.slice(start, end));
            }),
            fuzz(2000),
        );
    });

    it('answers for one text after another', () => {
        expect(mapNormalizedToOriginal(4, 'ab\r\ncd')).toBe(5);
        expect(mapNormalizedToOriginal(4, 'ab\ncd')).toBe(4);
        expect(mapNormalizedToOriginal(4, 'a\r\n\r\ncd')).toBe(6);
        expect(mapNormalizedToOriginal(4, 'ab\r\ncd')).toBe(5);
        expect(mapNormalizedToOriginal(4)).toBe(4);
        expect(mapNormalizedToOriginal(4, '')).toBe(4);
    });

    it('maps the positions of a large CRLF note in time that grows with the note, not its square', () => {
        const note = (lines: number) => Array.from({ length: lines }, () => '**bold** and *it*').join('\r\n');
        // As the decorator asks: a start and an end for each of six decorations a line.
        const mapAll = (original: string) => {
            const normalizedLength = original.length - (original.split('\r\n').length - 1);
            const started = performance.now();
            for (let pos = 0; pos < normalizedLength; pos += 3) { mapNormalizedToOriginal(pos, original); }
            return performance.now() - started;
        };
        // The first run pays for the engine warming up: it is not timed.
        mapAll(note(2000));
        const best = (lines: number) => Math.min(mapAll(note(lines)), mapAll(note(lines)), mapAll(note(lines)));

        const small = best(8000);
        const large = best(32000);
        // 8,000 lines took 9 seconds when each position walked the text. Four times the note
        // would then take sixteen times as long.
        expect(small).toBeLessThan(500);
        expect(large).toBeLessThan(8 * small + 50);
    });
});
