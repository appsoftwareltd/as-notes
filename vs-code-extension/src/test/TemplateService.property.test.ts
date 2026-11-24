import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyTemplatePlaceholders } from '../TemplateService.js';

/**
 * Template placeholders: known names and date formats are filled in, everything else in the
 * template is left as it was, and `\{{` writes a literal `{{`.
 *
 * Fixed seed and run count. `TEMPLATE_FUZZ_RUNS` and `TEMPLATE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.TEMPLATE_FUZZ_SEED;
    return { numRuns: Number(process.env.TEMPLATE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const context = { now: new Date(2026, 3, 5, 6, 7, 8), filename: 'Sample Page' };
const unknown = fc.oneof(fc.constantFrom('constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty', 'nope', 'Date', 'YYYYx', ' ', '$&'), fc.stringMatching(/^[a-z]{6,9}$/).filter((s) => !['filename', 'datetime', 'cursor'].includes(s)));
const text = fc.stringMatching(/^[A-Za-z $&.#\n-]{0,12}$/);

describe('applyTemplatePlaceholders', () => {
    it('leaves unknown placeholders as they are, and never throws', () => {
        fc.assert(
            fc.property(text, unknown, text, (a, name, b) => {
                const template = `${a}{{${name}}}${b}`;
                expect(applyTemplatePlaceholders(template, context)).toBe(template);
            }),
            fuzz(1000),
        );
    });

    it('fills in each known placeholder where it stands', () => {
        const known: Record<string, string> = { date: '2026-04-05', time: '06:07:08', datetime: '2026-04-05 06:07:08', filename: 'Sample Page', title: 'Sample Page', 'YYYY/MM/DD': '2026/04/05', 'DD-MM-YY': '05-04-26', 'HH:mm': '06:07' };
        fc.assert(
            fc.property(fc.array(fc.tuple(text, fc.constantFrom(...Object.keys(known)), fc.boolean())), (parts) => {
                const template = parts.map(([t, name, escaped]) => `${t}${escaped ? '\\' : ''}{{${name}}}`).join('');
                const expected = parts.map(([t, name, escaped]) => t + (escaped ? `{{${name}}}` : known[name])).join('');
                expect(applyTemplatePlaceholders(template, context)).toBe(expected);
            }),
            fuzz(1000),
        );
    });
});
