import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FrontMatterService } from '../src/FrontMatterService.js';

/**
 * Renaming a page rewrites one alias in its front matter. The rename must change that alias
 * and nothing else: the other aliases, the other keys, the body and the line endings stay as
 * they were, and the new alias reads back whatever characters it holds. Merging two documents
 * keeps the line endings of the one merged into and loses no line of either. A flag such as
 * `public` reads the same in every spelling YAML has for true and false, and a value that
 * cannot be read is reported, never passed over.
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
/** Aliases a plain YAML value cannot hold: quotes at either end, brackets, comments, colons, spaces around. */
const hard = fc.oneof(
    fc.constantFrom("'90s Music", 'The "Plan"', '"Quoted"', "'Single'", '[Draft] Plan', 'Plan [v2]', '# Heading', 'C#', 'a # b', 'Note: one', 'Ends with:', '- dash', '-dash', "It's", "''", 'back\\slash', 'a\\"b', '{x}', 'x, y', ' padded ', '[[Linked]] Page', '& and *', '---'),
    fc.string({ minLength: 1, maxLength: 10, unit: fc.constantFrom('a', 'B', ' ', '"', "'", '[', ']', '#', ':', ',', '\\', '-', '{', '}', '日') }),
);
/** An alias as it is read back: without wikilink brackets and the spaces around it. */
const asRead = (name: string) => name.replace(/\[\[|\]\]/g, '').trim();
const style = fc.constantFrom<'inline' | 'list' | 'single'>('inline', 'list', 'single');
const aliasSet = fc.uniqueArray(alias, { minLength: 1, maxLength: 4 });
const eol = fc.constantFrom('\n', '\r\n');
const quote = fc.constantFrom('', '"', "'");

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
                // "Reader's Log" cannot be written between single quotes as it is
                fc.pre(q !== "'" || ![...aliases, renamed].some((a) => a.includes("'")));
                const before = documentWith(aliases, style, end, q);
                const updated = service.updateAlias(before, old, renamed)!;
                expect(service.parseAliases(updated)).toEqual(aliases.map((a) => (a === old ? renamed : a)));
                // The line that holds the alias is the one line that differs, and its ending is kept
                const was = before.split('\n');
                const is = updated.split('\n');
                expect(is.length).toBe(was.length);
                expect(is.filter((line, i) => line !== was[i]).length).toBe(1);
                // Quotes and spaces stay too
                expect(updated).toBe(documentWith(aliases.map((a) => (a === old ? renamed : a)), style, end, q));
                expect(is.map((line) => line.endsWith('\r'))).toEqual(was.map((line) => line.endsWith('\r')));
            }),
            fuzz(3000),
        );
    });

    it('writes any one-line alias so that it reads back, and again when that alias is renamed', () => {
        fc.assert(
            fc.property(aliasSet, fc.nat(), hard, hard, style, eol, quote, (all, pick, first, second, style, end, q) => {
                const aliases = (style === 'single' ? all.slice(0, 1) : all).filter((a) => q !== "'" || !a.includes("'"));
                fc.pre(aliases.length > 0);
                const old = aliases[pick % aliases.length]!;
                fc.pre(asRead(first).length > 0 && asRead(second).length > 0);
                fc.pre(![...aliases, asRead(second)].includes(asRead(first)) && !aliases.includes(asRead(second)));
                const before = documentWith(aliases, style, end, q);

                const once = service.updateAlias(before, old, first)!;
                expect(service.parseAliases(once)).toEqual(aliases.map((a) => (a === old ? asRead(first) : a)));
                // The title, the tags and the body are as they were
                expect(once.split('\n').filter((line) => !/aliases|^\s*-|^\s*$/.test(line) || line.startsWith('#'))).toEqual(before.split('\n').filter((line) => !/aliases|^\s*-|^\s*$/.test(line) || line.startsWith('#')));
                expect(service.parseFrontMatterFields(once).title).toBe('Sample Page');

                // The alias just written is found under the name it reads back as, and renamed again
                const twice = service.updateAlias(once, asRead(first), second)!;
                expect(twice).not.toBeNull();
                expect(service.parseAliases(twice)).toEqual(aliases.map((a) => (a === old ? asRead(second) : a)));
                expect(twice.split('\n').slice(0, -1).every((line) => line.endsWith('\r') === (end === '\r\n'))).toBe(true);
            }),
            fuzz(3000),
        );
    });

    it('reads a list the same whether its items are indented or not', () => {
        fc.assert(
            fc.property(aliasSet, fc.constantFrom('', ' ', '  ', '    ', '\t'), eol, quote, fc.constantFrom('aliases', 'Aliases', 'ALIASES'), (aliases, indent, end, q, key) => {
                const page = (pad: string) => ['---', 'title: Sample Page', `${key}:`, ...aliases.filter((a) => q !== "'" || !a.includes("'")).map((a) => `${pad}- ${q}${a}${q}`), 'tags: [notes]', '---', 'Body'].join(end);
                expect(service.parseAliases(page(indent))).toEqual(service.parseAliases(page('  ')));
                expect(service.parseAliases(page(indent))).toEqual(aliases.filter((a) => q !== "'" || !a.includes("'")));
                expect(service.parseFrontMatterFields(page(indent)).aliases).toEqual(service.parseAliases(page(indent)));
            }),
            fuzz(500),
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

/** Every way YAML writes true and false. */
const SPELLINGS: [boolean, string][] = [[true, 'true'], [true, 'yes'], [true, 'on'], [true, 'y'], [false, 'false'], [false, 'no'], [false, 'off'], [false, 'n']];
const spelling = fc.tuple(fc.constantFrom(...SPELLINGS), fc.constantFrom('lower', 'upper', 'capital')).map(([[value, text], letters]) => ({
    value,
    text: letters === 'upper' ? text.toUpperCase() : letters === 'capital' ? text[0]!.toUpperCase() + text.slice(1) : text,
}));
const comment = fc.constantFrom('', ' # keep private', '  #note', '\t# not ready', ' # "quoted" comment');
const flagKey = fc.constantFrom('public', 'draft', 'assets', 'retina');
const separator = fc.constantFrom(': ', ':  ', ' : ', ':\t');

describe('flags', () => {
    it('reads true and false in every spelling, with quotes, comments, case and indentation', () => {
        fc.assert(
            fc.property(flagKey, fc.constantFrom('', 'u', 'c'), spelling, quote, comment, separator, fc.constantFrom('', ' ', '  '), fc.constantFrom('', ' '), eol, fc.boolean(), (key, keyCase, flag, q, note, colon, indent, trailing, end, quotedKey) => {
                const name = keyCase === 'u' ? key.toUpperCase() : keyCase === 'c' ? key[0]!.toUpperCase() + key.slice(1) : key;
                const line = `${indent}${quotedKey ? `"${name}"` : name}${colon}${q}${flag.text}${q}${note}${trailing}`;
                const page = ['---', `${indent}title: Sample`, line, `${indent}tags: [notes]`, '---', 'Body'].join(end);
                expect(service.parseFrontMatterFields(page)[key as 'public']).toBe(flag.value);
                expect(service.findUnreadableFlags(page, [key])).toEqual([]);
            }),
            fuzz(3000),
        );
    });

    it('reports every value it does not read as true or false, unless there is no value', () => {
        const value = fc.oneof(
            fc.constantFrom('maybe', 'flase', '0', '1', 'true false', '"true', "'no", 'yes!', '[true]', '!!bool true', 'tru e', '“false”'),
            fc.string({ minLength: 1, maxLength: 8, unit: fc.constantFrom('t', 'r', 'u', 'e', 'n', 'o', 'f', '"', "'", ' ', '#', '~', '1') }),
        );
        fc.assert(
            fc.property(fc.constantFrom('public', 'draft'), value, fc.constantFrom('', ' '), (key, text, indent) => {
                const page = `---\n${indent}title: Sample\n${indent}${key}: ${text}\n---\nBody`;
                const read = service.parseFrontMatterFields(page)[key as 'public'];
                const problems = service.findUnreadableFlags(page);
                const unquoted = text.replace(/(^|\s)#.*$/, '').trim();
                const empty = unquoted === '' || unquoted === '~';
                // Read, reported or empty: never passed over in silence
                expect(read !== undefined || problems.length > 0 || empty).toBe(true);
                // And never both read and reported
                expect(read !== undefined && problems.length > 0).toBe(false);
                if (read !== undefined) expect(SPELLINGS.filter(([value]) => value === read).map(([, word]) => word)).toContain(unquoted.replace(/^(["'])(.*)\1$/, '$2').toLowerCase());
            }),
            fuzz(3000),
        );
    });

    it('reports a flag that is written where it is not read', () => {
        const where = fc.constantFrom<(flag: string) => string>(
            (flag) => `---\ntitle: Sample\n  ${flag}\n---\nBody`,
            (flag) => `---\nsharing:\n    ${flag}\n---\nBody`,
            (flag) => `---\n${flag}\ntitle: Sample\n\nBody with no closing line`,
            (flag) => `---\ntitle: Sample\n${flag}\n  ---\nBody`,
            (flag) => `---\n${flag}\nwords that are not a key\n---\nBody`,
            (flag) => `\n---\n${flag}\n---\nBody`,
        );
        fc.assert(
            fc.property(fc.constantFrom('public', 'draft', 'Public', 'DRAFT'), spelling, where, (key, flag, write) => {
                const page = write(`${key}: ${flag.text}`);
                // Not read by the parser, so it must be reported
                expect(service.parseFrontMatterFields(page)[key.toLowerCase() as 'public']).toBeUndefined();
                expect(service.findUnreadableFlags(page)).toHaveLength(1);
            }),
            fuzz(300),
        );
    });
});

describe('strings', () => {
    const text = fc.string({ minLength: 1, maxLength: 16, unit: fc.constantFrom('a', 'B', ' ', '"', "'", '#', ':', '-', '\\', '日') });

    it('strips quotes only in pairs, and reads a plain value as it is written', () => {
        fc.assert(
            fc.property(text, fc.constantFrom('title', 'description', 'author'), (value, key) => {
                const trimmed = value.trim();
                fc.pre(trimmed.length > 0);
                const read = (written: string) => service.parseFrontMatterFields(`---\n${key}: ${written}\n---\n`)[key as 'title'];
                // In double or single quotes the text comes back, whatever quotes it holds itself
                expect(read(`"${value.replace(/[\\"]/g, '\\$&')}"`)).toBe(trimmed);
                expect(read(`'${value.replace(/'/g, "''")}'`)).toBe(trimmed);
                // Plain text that does not start with a quote is read as it is
                if (!/^["']/.test(trimmed)) expect(read(value)).toBe(trimmed);
                // Text that starts with a quote loses it only together with a closing one
                const plain = read(value) ?? '';
                expect(plain === trimmed || (trimmed.length - plain.length >= 2 && /^(["']).*\1/.test(trimmed))).toBe(true);
            }),
            fuzz(2000),
        );
    });
});

/** Lines front matter can hold: keys, lists indented or not, longer values with a "---" inside, comments. */
const entry = fc.oneof(
    fc.tuple(fc.constantFrom('title', 'status', 'owner', 'date', 'My Key', 'kind'), word).map(([key, value]) => [`${key}: ${value}`]),
    fc.tuple(fc.constantFrom('tags', 'topics', 'people'), fc.array(word, { minLength: 1, maxLength: 3 }), fc.constantFrom('', '  ')).map(([key, items, pad]) => [`${key}:`, ...items.map((item) => `${pad}- ${item}`)]),
    fc.tuple(fc.constantFrom('summary', 'notes'), fc.array(fc.oneof(word, fc.constantFrom('---', '', '# not a comment')), { minLength: 1, maxLength: 3 })).map(([key, lines]) => [`${key}: |`, ...lines.map((line) => `  ${line}`)]),
    fc.tuple(fc.constantFrom('links', 'refs'), fc.array(word, { minLength: 1, maxLength: 3 })).map(([key, items]) => [`${key}: [${items.join(', ')}]`]),
);
const entries = fc.uniqueArray(entry, { minLength: 1, maxLength: 5, selector: (lines) => lines[0]!.split(':')[0]!.toLowerCase() });
const bodyLine = fc.oneof(word, fc.constantFrom('---', '  ---', '- item', '# Heading', 'key: value', ''));
const body = fc.array(bodyLine, { maxLength: 6 }).map((lines) => lines.join('\n'));

describe('front matter and body', () => {
    it('are the two parts of the document: the fences, the front matter and the rest', () => {
        fc.assert(
            fc.property(entries, body, (blocks, rest) => {
                const frontMatter = blocks.flat().join('\n');
                const page = `---\n${frontMatter}\n---\n${rest}`;
                expect(service.extractFrontMatter(page)).toBe(frontMatter);
                expect(service.stripFrontMatter(page)).toBe(rest);
            }),
            fuzz(1000),
        );
    });

    it('leave a page whole when what follows its first "---" is not front matter', () => {
        fc.assert(
            fc.property(fc.array(word, { minLength: 1, maxLength: 3 }), body, fc.boolean(), (paragraph, rest, closed) => {
                // A rule, a paragraph of plain words, and perhaps another rule
                const page = `---\n${paragraph.join('\n')}\n${closed ? '---\n' : ''}${rest.replace(/^---$/gm, '***')}`;
                expect(service.stripFrontMatter(page)).toBe(page);
                expect(service.extractFrontMatter(page)).toBeNull();
            }),
            fuzz(500),
        );
    });
});

describe('mergeDocuments', () => {
    it('keeps every body line of both documents, and every source line under a key the target lacks', () => {
        fc.assert(
            fc.property(entries, entries, body, body, (targetBlocks, sourceBlocks, targetBody, sourceBody) => {
                const page = (blocks: string[][], text: string) => `---\n${blocks.flat().join('\n')}\n---\n${text}`;
                const merged = service.mergeDocuments(page(targetBlocks, targetBody), page(sourceBlocks, sourceBody));
                const frontMatter = service.extractFrontMatter(merged)!.split('\n');
                const mergedBody = service.stripFrontMatter(merged).split('\n');
                const keyOf = (block: string[]) => block[0]!.split(':')[0]!.toLowerCase();
                const targetKeys = new Set(targetBlocks.map(keyOf));

                // The target's front matter is there as it was, then each source entry the target lacks, whole
                expect(frontMatter.slice(0, targetBlocks.flat().length)).toEqual(targetBlocks.flat());
                expect(frontMatter.slice(targetBlocks.flat().length)).toEqual(sourceBlocks.filter((block) => !targetKeys.has(keyOf(block))).flat());

                // Each body is there, in order, without the blank lines at its ends
                const lines = (text: string) => text.replace(/^\n+|\n+$/g, '').split('\n').filter((line, i, all) => all.length > 1 || line !== '');
                expect(mergedBody.filter((line) => line !== '')).toEqual([...lines(targetBody), ...lines(sourceBody)].filter((line) => line !== ''));
            }),
            fuzz(1000),
        );
    });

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
