import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createErrorSvg, extractErrorMessage } from '../inline-editor/mermaid/error-handler';
import { ensureSvgDimensions, processSvg } from '../inline-editor/mermaid/svg-processor';

/**
 * The pictures the inline editor shows for Mermaid blocks (svg-processor.ts, error-handler.ts).
 * A diagram resized for the editor is still one `<svg>` with a real width and height, whatever
 * size the diagram says it has. The picture of an error is well-formed XML for any message
 * (VS Code shows nothing for a picture that is not), and gives its message back.
 *
 * Fixed seed and run count. `MERMAIDSVG_FUZZ_RUNS` and `MERMAIDSVG_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.MERMAIDSVG_FUZZ_SEED;
    return { numRuns: Number(process.env.MERMAIDSVG_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

/**
 * Whether `xml` is well-formed, as far as these pictures go: only characters XML may hold,
 * tags that open and close in order, and no `<` or bare `&` in text or attribute values.
 */
function wellFormed(xml: string): string | true {
    if (/[^\x09\x0A\x0D\x20-퟿-�\u{10000}-\u{10FFFF}]/u.test(xml)) { return 'a character XML cannot hold'; }
    const open: string[] = [];
    let at = 0;
    const token = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)/y;
    while (at < xml.length) {
        token.lastIndex = at;
        const m = token.exec(xml);
        if (!m) { return `not XML at ${at}: ${JSON.stringify(xml.slice(at, at + 30))}`; }
        at = token.lastIndex;
        const [, closing, name, attributes, selfClosing, text] = m;
        if (/&(?!(amp|lt|gt|quot|apos);)/.test(text ?? attributes ?? '')) { return 'a bare &'; }
        if (text !== undefined) { continue; }
        if (closing) {
            if (open.pop() !== name) { return `</${name}> closes nothing`; }
        } else if (!selfClosing) {
            open.push(name!);
        }
    }
    return open.length === 0 ? true : `<${open.pop()}> is not closed`;
}

const size = fc.oneof(
    fc.constantFrom('', '0', '100%', '100', '-5', 'NaN', 'Infinity', '1e400', 'auto', '12.5px', '1e-320'),
    fc.double({ min: -10, max: 5000, noNaN: true }).map(String),
);
const viewBox = fc.oneof(
    fc.constant(undefined),
    fc.tuple(size, size, size, size, fc.constantFrom(' ', ',', ', ', '  ')).map(([a, b, c, d, sep]) => [a, b, c, d].join(sep)),
    fc.constantFrom('0 0', 'none', ''),
);
const diagram = fc.record({ width: fc.option(size, { nil: undefined }), height: fc.option(size, { nil: undefined }), viewBox }).map(({ width, height, viewBox: box }) => {
    const attribute = (name: string, value: string | undefined) => (value === undefined ? '' : ` ${name}="${value}"`);
    return `<svg xmlns="http://www.w3.org/2000/svg"${attribute('width', width)}${attribute('height', height)}${attribute('viewBox', box)} style="max-width: 300px;"><g><rect x="1" y="2" width="3" height="4"/></g></svg>`;
});

/** The numbers of the picture's own width and height. */
function dimensions(svg: string): { width: number; height: number; svgs: number } {
    const tag = /^<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
    const number = (name: string) => Number(new RegExp(`\\s${name}="([^"]*)px"`).exec(tag)?.[1] ?? NaN);
    return { width: number('width'), height: number('height'), svgs: (svg.match(/<svg\b/g) ?? []).length };
}

describe('a Mermaid diagram resized for the editor', () => {
    it('is one svg with a real width and the height asked for, whatever size the diagram gives', () => {
        fc.assert(
            fc.property(diagram, fc.integer({ min: 1, max: 2000 }), (svg, height) => {
                const result = processSvg(svg, height);
                expect(wellFormed(result)).toBe(true);
                const { width, height: resultHeight, svgs } = dimensions(result);
                expect(svgs).toBe(1);
                expect(resultHeight).toBe(height);
                expect(Number.isFinite(width) && width > 0, `width ${width} of ${result.slice(0, 160)}`).toBe(true);
            }),
            fuzz(2000),
        );
    });

    it('keeps the proportions of a diagram that says its size', () => {
        const result = processSvg('<svg width="100%" viewBox="0 0 300 100"><g/></svg>', 50);
        expect(dimensions(result)).toEqual({ width: 150, height: 50, svgs: 1 });
    });

    it('is given the width and height asked for in a hover', () => {
        fc.assert(
            fc.property(diagram, fc.integer({ min: 1, max: 2000 }), fc.integer({ min: 1, max: 2000 }), (svg, width, height) => {
                const result = ensureSvgDimensions(svg, width, height);
                expect(wellFormed(result)).toBe(true);
                expect(dimensions(result)).toEqual({ width, height, svgs: 1 });
            }),
            fuzz(500),
        );
    });
});

const messageWord = fc.oneof(
    fc.constantFrom('Parse', 'error', 'on', 'line', '3:', '<b>', 'A-->B', '&amp;', '"quoted"', "it's", ']]>', '<!--', '日本', '&', '<', '\u0000', '\u0008x', '￿', '\uD83D', 'é'),
    fc.string({ minLength: 1, maxLength: 12 }),
    fc.string({ unit: 'grapheme', minLength: 1, maxLength: 6 }),
);
const message = fc.array(messageWord, { maxLength: 30 }).map((words) => words.join(' '));

describe('the picture of a Mermaid error', () => {
    it('is well-formed XML for any message, at any size', () => {
        fc.assert(
            fc.property(message, fc.integer({ min: 0, max: 1200 }), fc.integer({ min: 0, max: 600 }), fc.boolean(), (text, width, height, dark) => {
                expect(wellFormed(createErrorSvg(text, width, height, dark))).toBe(true);
            }),
            fuzz(2000),
        );
    });

    it('gives its message back, so that the picture can be drawn again at another size', () => {
        // Words XML can hold. The others are shown as U+FFFD, which is tested above.
        const printable = fc.array(fc.constantFrom('Parse', 'error', 'on', 'line', '3:', '<b>', 'A-->B', '&amp;', '"quoted"', "it's", '&', '<', '日本'), { minLength: 1, maxLength: 12 })
            .map((words) => words.join(' '));
        fc.assert(
            fc.property(printable, fc.boolean(), (text, dark) => {
                // Large enough to hold every line of the message.
                const svg = createErrorSvg(text, 800, 400, dark);
                expect(extractErrorMessage(svg)).toBe(text);
                // Drawn again from what was read out of it, it is the same picture.
                expect(createErrorSvg(extractErrorMessage(svg)!, 800, 400, dark)).toBe(svg);
            }),
            fuzz(1000),
        );
    });

    it('has no message to give when there is none', () => {
        expect(extractErrorMessage(createErrorSvg('', 400, 200, false))).toBeNull();
        expect(extractErrorMessage('<svg/>')).toBeNull();
    });
});
