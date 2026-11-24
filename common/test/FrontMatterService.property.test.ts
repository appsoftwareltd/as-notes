import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FrontMatterService } from '../src/FrontMatterService.js';

/**
 * Renaming a page rewrites one alias in its front matter. The rename must change that alias
 * and nothing else: the other aliases, the other keys, the body and the line endings stay as
 * they were. Merging two documents keeps the line endings of the one merged into.
 *
 * Fixed seed and run count. `FRONTMATTER_FUZZ_RUNS` and `FRONTMATTER_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.FRONTMATTER_FUZZ_SEED;
    return { numRuns: Number(process.env.FRONTMATTER_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const service = new FrontMatterService();

const word = fc.stringMatching(/^[A-Z][a-z]{1,8}( [A-Z][a-z]{1,8})?$/);
/** Names that contain one another, a key or a body word, or characters String.replace treats specially. */
const awkward = fc.constantFrom('Notes', 'Garden Notes', 'Notes Garden', 'Note', 'aliases', 'Sample', 'title', 'Body', '$&', '$1 Off', "Reader's Log", 'C++');
const alias = fc.oneof(word, awkward);
const aliasSet = fc.uniqueArray(alias, { minLength: 1, maxLength: 4 });
const eol = fc.constantFrom('\n', '\r\n');
const quote = fc.constantFrom('', '"');

function documentWith(aliases: string[], style: 'inline' | 'list' | 'single', eol: string, quote: string): string {
    const values = aliases.map((a) => `${quote}${a}${quote}`);
    const block = style === 'inline' ? [`aliases: [${values.join(', ')}]`] : style === 'single' ? [`aliases: ${values[0]}`] : ['aliases:', ...values.map((a) => `  - ${a}`)];
    return ['---', 'title: Sample Page', ...block, 'tags: [notes]', '---', '', '# Sample Page', '', 'Body text.', ''].join(eol);
}

describe('updateAlias', () => {
    it('renames the one alias and changes nothing else, in every style and line ending', () => {
        fc.assert(
            fc.property(aliasSet, fc.nat(), alias, fc.constantFrom<'inline' | 'list' | 'single'>('inline', 'list', 'single'), eol, quote, (all, pick, renamed, style, end, q) => {
                const aliases = style === 'single' ? all.slice(0, 1) : all;
                const old = aliases[pick % aliases.length]!;
                fc.pre(!aliases.includes(renamed));
                const before = documentWith(aliases, style, end, q);
                const updated = service.updateAlias(before, old, renamed)!;
                expect(service.parseAliases(updated)).toEqual(aliases.map((a) => (a === old ? renamed : a)));
                // The line that holds the alias is the one line that differs, and its ending is kept
                const was = before.split('\n');
                const is = updated.split('\n');
                expect(is.length).toBe(was.length);
                expect(is.filter((line, i) => line !== was[i]).length).toBe(1);
                // Quotes and spaces stay too, except around a list item, whose line is written anew
                const renamedAll = documentWith(aliases.map((a) => (a === old ? renamed : a)), style, end, q);
                expect(style === 'list' ? updated.replaceAll(q || '\0', '') : updated).toBe(style === 'list' ? renamedAll.replaceAll(q || '\0', '') : renamedAll);
                expect(is.map((line) => line.endsWith('\r'))).toEqual(was.map((line) => line.endsWith('\r')));
            }),
            fuzz(3000),
        );
    });

    it('returns null for a name that is not an alias, even when one contains it', () => {
        fc.assert(
            fc.property(aliasSet, alias, fc.constantFrom<'inline' | 'list' | 'single'>('inline', 'list', 'single'), eol, (all, name, style, end) => {
                const aliases = style === 'single' ? all.slice(0, 1) : all;
                fc.pre(!aliases.includes(name));
                expect(service.updateAlias(documentWith(aliases, style, end, ''), name, 'New Name')).toBeNull();
            }),
            fuzz(1000),
        );
    });

    it('turns an inline array into a list when the new alias has a comma', () => {
        fc.assert(
            fc.property(aliasSet, word, word, eol, (aliases, left, right, end) => {
                const renamed = `${left}, ${right}`;
                const updated = service.updateAlias(documentWith(aliases, 'inline', end, ''), aliases[0]!, renamed)!;
                expect(service.parseAliases(updated)).toEqual([renamed, ...aliases.slice(1)]);
                expect(updated.split(end).length).toBe(updated.split('\n').length);
            }),
            fuzz(300),
        );
    });
});

describe('mergeDocuments', () => {
    it('keeps the target line endings throughout, and both sets of aliases', () => {
        fc.assert(
            fc.property(aliasSet, aliasSet, eol, eol, (target, source, targetEnd, sourceEnd) => {
                const merged = service.mergeDocuments(documentWith(target, 'list', targetEnd, ''), documentWith(source, 'inline', sourceEnd, ''));
                expect(service.parseAliases(merged)).toEqual([...target, ...source.filter((a) => !target.includes(a))]);
                expect(merged.split('\n').slice(0, -1).every((line) => line.endsWith('\r') === (targetEnd === '\r\n'))).toBe(true);
            }),
            fuzz(500),
        );
    });
});
