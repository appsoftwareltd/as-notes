import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FrontMatterService } from '../src/FrontMatterService.js';

/**
 * Renaming a page rewrites one alias in its front matter. The rename must change that alias
 * and nothing else: the other aliases, the other keys, the body and the line endings stay as
 * they were.
 *
 * Rules the code breaks are kept as `it.fails`, with the counterexample in the comment. The
 * general property leaves those shapes out: no alias is part of another, and lines end in LF.
 *
 * Fixed seed and run count. `FRONTMATTER_FUZZ_RUNS` and `FRONTMATTER_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.FRONTMATTER_FUZZ_SEED;
    return { numRuns: Number(process.env.FRONTMATTER_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const service = new FrontMatterService();

const word = fc.stringMatching(/^[A-Z][a-z]{1,8}( [A-Z][a-z]{1,8})?$/);
const aliasSet = fc.uniqueArray(word, { minLength: 1, maxLength: 4 });

function documentWith(aliases: string[], style: 'inline' | 'list', eol = '\n'): string {
    const block = style === 'inline' ? [`aliases: [${aliases.join(', ')}]`] : ['aliases:', ...aliases.map((a) => `  - ${a}`)];
    return ['---', 'title: Sample Page', ...block, 'tags: [notes]', '---', '', '# Sample Page', '', 'Body text.'].join(eol);
}

describe('updateAlias', () => {
    it('renames the one alias, in either style, when no alias contains another', () => {
        fc.assert(
            fc.property(aliasSet, fc.nat(), word, fc.constantFrom<'inline' | 'list'>('inline', 'list'), (aliases, pick, renamed, style) => {
                fc.pre(aliases.every((a) => aliases.every((b) => a === b || !b.includes(a))));
                fc.pre(!aliases.includes(renamed) && !'aliases title tags Sample Page Body text notes'.includes(aliases[pick % aliases.length]!));
                const old = aliases[pick % aliases.length]!;
                const updated = service.updateAlias(documentWith(aliases, style), old, renamed);
                expect(updated).not.toBeNull();
                expect(service.parseAliases(updated!)).toEqual(aliases.map((a) => (a === old ? renamed : a)));
                expect(service.stripFrontMatter(updated!)).toBe(service.stripFrontMatter(documentWith(aliases, style)));
            }),
            fuzz(1000),
        );
    });

    // Bug: the inline style replaces the first occurrence of the old alias's text anywhere on
    // the `aliases:` line, so an alias that is part of an earlier one renames the earlier one.
    // Counterexample: aliases [Garden Notes, Notes], rename "Notes" to "Log" gives
    // [Garden Log, Notes].
    it.fails('renames the one alias when it is part of another alias', () => {
        fc.assert(
            fc.property(word, word, word, (head, old, renamed) => {
                fc.pre(head !== old && renamed !== old && !old.includes(' '));
                const aliases = [`${head} ${old}`, old];
                const updated = service.updateAlias(documentWith(aliases, 'inline'), old, renamed);
                expect(service.parseAliases(updated!)).toEqual([`${head} ${old}`, renamed]);
            }),
            fuzz(200),
        );
    });

    // Bug: the content is split on /\r?\n/ and joined with "\n", so renaming an alias in a file
    // with Windows line endings rewrites every line ending in the file. Counterexample: any
    // CRLF document.
    it.fails('keeps the line endings of the file', () => {
        fc.assert(
            fc.property(aliasSet, word, (aliases, renamed) => {
                fc.pre(!aliases.includes(renamed));
                const updated = service.updateAlias(documentWith(aliases, 'list', '\r\n'), aliases[0]!, renamed);
                expect(updated!.split('\r\n').length).toBe(documentWith(aliases, 'list', '\r\n').split('\r\n').length);
            }),
            fuzz(100),
        );
    });
});
