/**
 * Lightweight YAML front matter parser for extracting metadata from markdown files.
 *
 * Supports the standard YAML front matter format delimited by `---` fences at
 * the start of the file. Extracts the `aliases` field and general front matter
 * fields used for publishing (public, title, order, description, layout, assets,
 * retina, draft, date).
 *
 * Supports two alias formats:
 *
 * List style:
 * ```yaml
 * ---
 * aliases:
 *   - Alias One
 *   - Alias Two
 * ---
 * ```
 *
 * Inline array style:
 * ```yaml
 * ---
 * aliases: [Alias One, Alias Two]
 * ---
 * ```
 *
 * Alias values are plain strings -- any accidental `[[` or `]]` bracket syntax
 * is stripped automatically.
 */

/** Typed front matter fields for publishing and metadata. */
export interface FrontMatterFields {
    public?: boolean;
    title?: string;
    order?: number;
    description?: string;
    layout?: string;
    assets?: boolean;
    retina?: boolean;
    draft?: boolean;
    date?: string;
    author?: string;
    image?: string;
    aliases?: string[];
}

export class FrontMatterService {

    /**
     * Extract the raw front matter block from markdown content.
     * Returns the text between the first two `---` lines, or null if
     * no valid front matter block is found.
     *
     * Front matter must start at the very beginning of the file (line 0).
     */
    extractFrontMatter(content: string): string | null {
        const lines = content.split(/\r?\n/);
        const closing = this.closingFenceIndex(lines);
        if (closing === -1) {
            return null;
        }
        // Return the block between the fences (exclusive of the --- lines)
        return lines.slice(1, closing).join('\n');
    }

    /**
     * The index of the line that closes the front matter these lines start with, or -1 when
     * they start with none.
     *
     * The closing `---` is at the start of its line: an indented `---` is text inside a value.
     * The lines between must read as YAML (keys, list items, comments, indented text). A page
     * that starts with a horizontal rule, has a paragraph and then another rule has no front
     * matter, and keeps its paragraph.
     */
    private closingFenceIndex(lines: string[]): number {
        if (lines.length === 0 || lines[0].trim() !== '---') {
            return -1;
        }
        for (let i = 1; i < lines.length; i++) {
            if (FrontMatterService.CLOSING_FENCE.test(lines[i])) {
                return lines.slice(1, i).every(line => FrontMatterService.YAML_LINE.test(line)) ? i : -1;
            }
        }
        return -1; // No closing fence found
    }

    private static readonly CLOSING_FENCE = /^---\s*$/;
    /** A line front matter can hold: blank, indented, a comment, a list item, the end of a flow value, or a key. */
    private static readonly YAML_LINE = /^(\s|$|#|-(\s|$)|[\]}]|.*:(\s|$))/;
    /** A key at the start of a line. Group 1 is the key, without the quotes YAML allows around it. */
    private static readonly KEY_LINE = /^["']?(\w[\w-]*)["']?\s*:|^([^\s#-][^:]*?)\s*:(?:\s|$)/;
    private static readonly LIST_ITEM = /^\s*-(?:\s+(.*))?$/;

    /** The key a line starts, in lower case, or null when the line starts none. */
    private keyOf(line: string): string | null {
        const match = FrontMatterService.KEY_LINE.exec(line);
        return match ? (match[1] ?? match[2]).replace(/^["']|["']$/g, '').toLowerCase() : null;
    }

    /**
     * Front matter lines with the indentation of the first key removed from every line that has
     * it. YAML allows a document that is indented as a whole, so ` public: false` under `---` is
     * a key like any other. A line indented further than the first key stays indented.
     */
    private outdented(lines: string[]): string[] {
        const pad = this.indentOfFirstKey(lines);
        return pad ? lines.map(line => (line.startsWith(pad) ? line.slice(pad.length) : line)) : lines;
    }

    /**
     * Strip the front matter block from markdown content.
     * Returns the content after the closing `---` fence.
     * If no front matter exists, returns the original content unchanged.
     */
    stripFrontMatter(content: string): string {
        const lines = content.split(/\r?\n/);
        const closing = this.closingFenceIndex(lines);
        if (closing === -1) {
            return content; // No front matter, return as-is
        }

        // Return everything after the closing fence
        return lines.slice(closing + 1).join('\n');
    }

    /**
     * Parse general front matter fields from markdown content.
     * Returns a typed object with known publishing/metadata fields.
     * Unknown fields are ignored.
     */
    parseFrontMatterFields(content: string): FrontMatterFields {
        const frontMatter = this.extractFrontMatter(content);
        if (!frontMatter) {
            return {};
        }

        const fields: FrontMatterFields = {};
        const lines = this.outdented(frontMatter.split(/\r?\n/));

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            // Match top-level key: value pairs (not indented list items)
            const kvMatch = line.match(/^["']?(\w[\w-]*)["']?\s*:\s*(.*)/);
            if (!kvMatch) {
                continue;
            }

            const key = kvMatch[1].toLowerCase();
            const rawValue = kvMatch[2].trim();

            switch (key) {
                case 'public':
                    fields.public = this.parseBooleanValue(rawValue);
                    break;
                case 'title':
                    fields.title = this.parseStringValue(rawValue);
                    break;
                case 'order':
                    fields.order = this.parseNumberValue(rawValue);
                    break;
                case 'description':
                    fields.description = this.parseStringValue(rawValue);
                    break;
                case 'layout':
                    fields.layout = this.parseStringValue(rawValue);
                    break;
                case 'assets':
                    fields.assets = this.parseBooleanValue(rawValue);
                    break;
                case 'retina':
                    fields.retina = this.parseBooleanValue(rawValue);
                    break;
                case 'draft':
                    fields.draft = this.parseBooleanValue(rawValue);
                    break;
                case 'date':
                    fields.date = this.parseStringValue(rawValue);
                    break;
                case 'author':
                    fields.author = this.parseStringValue(rawValue);
                    break;
                case 'image':
                    fields.image = this.parseStringValue(rawValue);
                    break;
                case 'aliases':
                    fields.aliases = this.parseAliasesFromLine(rawValue, lines, i);
                    break;
            }
        }

        return fields;
    }

    /**
     * Parse aliases from markdown file content.
     *
     * Extracts the `aliases:` field from the YAML front matter and returns
     * an array of alias name strings. Returns an empty array if no front
     * matter exists or no aliases are defined.
     *
     * Strips any accidental `[[` / `]]` wikilink brackets from alias values.
     */
    parseAliases(content: string): string[] {
        const frontMatter = this.extractFrontMatter(content);
        if (!frontMatter) {
            return [];
        }

        return this.parseAliasesFromFrontMatter(frontMatter);
    }

    /**
     * Parse the aliases field from a front matter block (without the --- fences).
     */
    private parseAliasesFromFrontMatter(frontMatter: string): string[] {
        const lines = this.outdented(frontMatter.split(/\r?\n/));

        // Find the aliases: line
        let aliasLineIndex = -1;
        let aliasLineContent = '';
        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(/^["']?aliases["']?\s*:\s*(.*)/i);
            if (match) {
                aliasLineIndex = i;
                aliasLineContent = match[1].trim();
                break;
            }
        }

        if (aliasLineIndex === -1) {
            return [];
        }

        return this.parseAliasesFromLine(aliasLineContent, lines, aliasLineIndex);
    }

    /**
     * Parse aliases from the value portion of an aliases: line + subsequent lines.
     */
    private parseAliasesFromLine(value: string, lines: string[], lineIndex: number): string[] {
        // Check for inline array: aliases: [Alias One, Alias Two]
        if (value.startsWith('[')) {
            return this.parseInlineArray(value);
        }

        // Check for a single inline value: aliases: Some Alias
        if (value.length > 0) {
            const cleaned = this.cleanAliasValue(value);
            return cleaned ? [cleaned] : [];
        }

        // List style: collect the `- item` lines that follow, indented or not
        return this.parseListItems(lines, lineIndex + 1);
    }

    /**
     * Parse an inline array like `[Alias One, Alias Two]`.
     */
    private parseInlineArray(value: string): string[] {
        const inner = this.splitInlineArray(value).inner;
        if (inner.trim().length === 0) {
            return [];
        }

        return this.splitInlineItems(inner)
            .map(item => this.cleanAliasValue(item.trim()))
            .filter((item): item is string => item !== null && item.length > 0);
    }

    /**
     * The parts of an inline array value: what is between the brackets, the closing bracket if
     * there is one, and what follows it (a comment).
     */
    private splitInlineArray(value: string): { inner: string; closing: string; after: string } {
        // The closing bracket is the first one outside a quoted item that only a comment follows
        let itemStart = 1;
        let i = 1;
        while (i < value.length) {
            const lead = value.slice(itemStart, i).trim().length === 0;
            const quoted = lead ? this.readQuoted(value.slice(i)) : null;
            if (quoted) {
                i = value.length - quoted.rest.length;
                continue;
            }
            if (value[i] === ',') {
                itemStart = i + 1;
            } else if (value[i] === ']' && /^\s*(#.*)?$/.test(value.slice(i + 1))) {
                return { inner: value.slice(1, i), closing: ']', after: value.slice(i + 1) };
            }
            i++;
        }
        return { inner: value.slice(1), closing: '', after: '' };
    }

    /**
     * Split the inside of an inline array at its commas. A comma inside a quoted item is part
     * of the item. Each item is returned as written, with the spaces around it.
     */
    private splitInlineItems(inner: string): string[] {
        const items: string[] = [];
        let start = 0;
        let i = 0;
        while (i <= inner.length) {
            // A quote opens only at the start of an item: "Reader's Log" holds an apostrophe, not a quote
            const lead = inner.slice(start, i).trim().length === 0;
            const quoted = lead && i < inner.length ? this.readQuoted(inner.slice(i)) : null;
            if (quoted) {
                i = inner.length - quoted.rest.length;
            } else if (i === inner.length || inner[i] === ',') {
                items.push(inner.slice(start, i));
                start = ++i;
            } else {
                i++;
            }
        }
        return items;
    }

    /**
     * Parse list-style items starting from the given line index.
     * Collects lines matching `- value`, indented or not (YAML allows both), until a
     * non-list line is hit.
     */
    private parseListItems(lines: string[], startIndex: number): string[] {
        const aliases: string[] = [];

        for (let i = startIndex; i < lines.length; i++) {
            const match = lines[i].match(FrontMatterService.LIST_ITEM);
            if (!match) {
                break; // End of list
            }
            const cleaned = this.cleanAliasValue((match[1] ?? '').trim());
            if (cleaned && cleaned.length > 0) {
                aliases.push(cleaned);
            }
        }

        return aliases;
    }

    /**
     * Clean an alias value by stripping accidental wikilink brackets and
     * surrounding quotes.
     *
     * @returns The cleaned string, or null if the result is empty.
     */
    private cleanAliasValue(value: string): string | null {
        // Strip surrounding quotes (single or double)
        let cleaned = this.unquote(value.trim());
        // Strip any [[ or ]] bracket syntax
        cleaned = cleaned.replace(/\[\[|\]\]/g, '');
        cleaned = cleaned.trim();
        return cleaned.length > 0 ? cleaned : null;
    }

    /**
     * A quoted scalar at the start of a raw value: its text, and what follows the closing quote.
     * Null when the value does not start with a quote, or the quote never closes.
     * Inside double quotes `\"` and `\\` are a quote and a backslash; inside single quotes `''`
     * is an apostrophe.
     */
    private readQuoted(raw: string): { text: string; rest: string } | null {
        const quote = raw[0];
        if (quote !== '"' && quote !== "'") {
            return null;
        }
        let text = '';
        for (let i = 1; i < raw.length; i++) {
            const ch = raw[i];
            if (quote === '"' && ch === '\\' && (raw[i + 1] === '"' || raw[i + 1] === '\\')) {
                text += raw[++i];
            } else if (quote === "'" && ch === "'" && raw[i + 1] === "'") {
                text += raw[++i];
            } else if (ch === quote) {
                return { text, rest: raw.slice(i + 1) };
            } else {
                text += ch;
            }
        }
        return null;
    }

    /**
     * The text of a scalar value: the inside of a pair of quotes (a comment may follow the
     * closing quote, after a space, as YAML has it), or the value as it is written. A quote without its pair is part of the
     * text: `Why I said "no"` keeps both of its quotes.
     */
    private unquote(value: string): string {
        const quoted = this.readQuoted(value);
        return quoted && /^\s*$|^\s+#/.test(quoted.rest) ? quoted.text : value;
    }

    /** A plain (unquoted) value without the `# comment` that follows it. */
    private withoutComment(value: string): string {
        if (value.startsWith('"') || value.startsWith("'")) {
            return value; // unquote() drops a comment after the closing quote
        }
        const at = value.search(/(^|\s)#/);
        return at === -1 ? value : value.slice(0, at).trimEnd();
    }

    /**
     * Parse a boolean value from a YAML string.
     * Recognises every YAML spelling, in any case: `true`, `yes`, `on`, `y` and `false`, `no`,
     * `off`, `n`, plain or in quotes, with or without a comment after it.
     */
    private parseBooleanValue(value: string): boolean | undefined {
        const lower = this.unquote(this.withoutComment(value)).trim().toLowerCase();
        if (lower === 'true' || lower === 'yes' || lower === 'on' || lower === 'y') {
            return true;
        }
        if (lower === 'false' || lower === 'no' || lower === 'off' || lower === 'n') {
            return false;
        }
        return undefined;
    }

    /** Whether a raw value is YAML's "no value": nothing, a comment alone, `~` or `null`. */
    private isEmptyValue(value: string): boolean {
        const plain = this.withoutComment(value).trim().toLowerCase();
        return !/^["']/.test(value.trim()) && (plain === '' || plain === '~' || plain === 'null');
    }

    /**
     * Front matter values this parser cannot read as true or false, in words for the person who
     * wrote the page. Empty when every flag is readable or absent.
     *
     * `parseFrontMatterFields` leaves an unreadable flag undefined, which a caller then treats
     * as "not set". For `public` and `draft` that would publish a page its writer marked
     * private, so the publisher asks here first and stops on any answer.
     *
     * Reported: a value that is no YAML boolean (`public: maybe`), a flag given twice with
     * different values, a flag indented under another key or out of line with the keys around
     * it, and a flag in a block that looks like front matter but is not read as front matter
     * (it does not start on the first line, is never closed, or holds a line that is not YAML).
     *
     * @param content - The whole markdown file.
     * @param keys - The flags to check, in lower case.
     */
    findUnreadableFlags(content: string, keys: string[] = ['public', 'draft']): string[] {
        const lines = content.split(/\r?\n/);
        const opening = lines.findIndex(line => line.trim().length > 0);
        if (opening === -1 || lines[opening].trim() !== '---') {
            return [];
        }

        let closing = -1;
        for (let i = opening + 1; i < lines.length && closing === -1; i++) {
            if (FrontMatterService.CLOSING_FENCE.test(lines[i])) {
                closing = i;
            }
        }
        // Without a closing fence, the lines up to the first blank one are what was meant as front matter
        const blank = lines.findIndex((line, i) => i > opening && line.trim().length === 0);
        const end = closing !== -1 ? closing : blank !== -1 ? blank : lines.length;
        const block = lines.slice(opening + 1, end);

        const flag = new RegExp(`^(\\s*)["']?(${keys.join('|')})["']?\\s*:\\s*(.*)$`, 'i');
        const named = block
            .map((line, i) => ({ match: flag.exec(line), lineNumber: opening + 2 + i }))
            .filter((entry): entry is { match: RegExpExecArray; lineNumber: number } => entry.match !== null);
        if (named.length === 0) {
            return [];
        }
        const names = [...new Set(named.map(entry => `"${entry.match[2].toLowerCase()}"`))].join(' and ');

        if (opening > 0) {
            return [`${names} is set in a block that does not start on the first line, so it is not read as front matter. Move the opening "---" to line 1.`];
        }
        if (closing === -1) {
            return [`${names} is set after an opening "---", but no "---" line closes the front matter. Add a line with only "---" after the last key.`];
        }
        const stray = block.findIndex(line => !FrontMatterService.YAML_LINE.test(line));
        if (stray !== -1) {
            return [`${names} is set, but line ${stray + 2} ("${block[stray].trim()}") is not a "key: value" line, so the block is not read as front matter. Fix or remove that line.`];
        }

        const problems: string[] = [];
        const first = block.find(line => line.trim().length > 0 && !line.trimStart().startsWith('#'))!;
        const pad = first.length - first.trimStart().length;
        const seen = new Map<string, boolean>();
        for (const { match, lineNumber } of named) {
            const key = match[2].toLowerCase();
            const raw = match[3].trim();
            if (match[1].length !== pad) {
                problems.push(`"${key}" on line ${lineNumber} is indented differently from the first key, so it is not read. Start it in the same column.`);
                continue;
            }
            if (this.isEmptyValue(raw)) {
                continue; // No value: the flag is not set
            }
            const value = this.parseBooleanValue(raw);
            if (value === undefined) {
                problems.push(`"${key}: ${raw}" on line ${lineNumber} is not a value that can be read. Write true or false.`);
            } else if (seen.has(key) && seen.get(key) !== value) {
                problems.push(`"${key}" is set to both true and false (line ${lineNumber}). Keep one.`);
            } else {
                seen.set(key, value);
            }
        }
        return problems;
    }

    /**
     * Parse a string value, stripping surrounding quotes.
     */
    private parseStringValue(value: string): string | undefined {
        if (value.length === 0) {
            return undefined;
        }
        // Strip surrounding quotes (single or double), in pairs only
        return this.unquote(value).trim() || undefined;
    }

    /**
     * Parse a numeric value, plain or in quotes, with or without a comment after it.
     */
    private parseNumberValue(value: string): number | undefined {
        const text = this.unquote(this.withoutComment(value)).trim();
        if (text.length === 0) {
            return undefined;
        }
        const num = Number(text);
        return Number.isFinite(num) ? num : undefined;
    }

    /**
     * Update a specific alias in the front matter of a markdown file.
     * Returns the modified file content, or null if the alias was not found.
     * Only that alias changes: every other line keeps its text and its line ending.
     *
     * Handles list-style, inline array and single value formats. An inline array cannot hold
     * an alias with a comma, so it becomes a list when the new alias has one.
     */
    updateAlias(content: string, oldAlias: string, newAlias: string): string | null {
        // Splitting on "\n" alone leaves each line its own "\r"
        const lines = content.split('\n');
        const closingIndex = this.closingFenceIndex(lines);
        if (closingIndex === -1) {
            return null;
        }

        // Find the aliases: line within the front matter, at the indentation of the first key
        const block = lines.slice(1, closingIndex);
        const pad = this.indentOfFirstKey(block);
        const aliasLine = new RegExp(`^(${pad}["']?(aliases)["']?\\s*:\\s*)(.*?)(\\s*)$`, 'i');
        let aliasLineIndex = -1;
        for (let i = 1; i < closingIndex; i++) {
            if (aliasLine.test(lines[i])) {
                aliasLineIndex = i;
                break;
            }
        }
        if (aliasLineIndex === -1) {
            return null;
        }

        const [, key, keyName, value, tail] = lines[aliasLineIndex].match(aliasLine)!;

        // Inline array format: aliases: [Alias One, Alias Two]
        if (value.startsWith('[')) {
            const { inner, closing, after } = this.splitInlineArray(value);
            const items = this.splitInlineItems(inner);
            const at = items.findIndex(item => this.cleanAliasValue(item.trim()) === oldAlias);
            if (at === -1) {
                return null; // oldAlias not found
            }
            if (newAlias.includes(',')) {
                const aliases = this.parseInlineArray(value);
                const list = aliases.map(alias => `${pad}  - ${this.formatAliasValue(alias === oldAlias ? newAlias : alias, '', false)}${tail}`);
                lines.splice(aliasLineIndex, 1, `${pad}${keyName}:${tail}`, ...list);
                return lines.join('\n');
            }
            items[at] = this.replaceAliasValue(items[at], newAlias, true);
            lines[aliasLineIndex] = `${key}[${items.join(',')}${closing}${after}${tail}`;
            return lines.join('\n');
        }

        // Single inline value: aliases: Some Alias
        if (value.length > 0) {
            if (this.cleanAliasValue(value) !== oldAlias) {
                return null;
            }
            lines[aliasLineIndex] = key + this.replaceAliasValue(value, newAlias, false) + tail;
            return lines.join('\n');
        }

        // List style: find the matching `- oldAlias` line
        for (let i = aliasLineIndex + 1; i < closingIndex; i++) {
            const match = lines[i].match(/^(\s*-\s+)(.*?)(\s*)$/);
            if (!match) {
                break;
            }
            if (this.cleanAliasValue(match[2]) === oldAlias) {
                lines[i] = match[1] + this.replaceAliasValue(match[2], newAlias, false) + match[3];
                return lines.join('\n');
            }
        }

        return null; // alias not found
    }

    /** The indentation of the first key of a front matter block: empty unless the whole block is indented. */
    private indentOfFirstKey(block: string[]): string {
        const first = block.find(line => line.trim().length > 0 && !line.trimStart().startsWith('#'));
        return first ? first.slice(0, first.length - first.trimStart().length) : '';
    }

    /**
     * Put a new alias in place of a raw value, keeping the spaces and the kind of quotes around
     * it. A value that had no quotes gets them when the new alias would not read back without.
     */
    private replaceAliasValue(raw: string, alias: string, inline: boolean): string {
        const [, before, body, after] = raw.match(/^(\s*)(.*?)(\s*)$/)!;
        const quoted = this.readQuoted(body);
        const style = quoted && quoted.rest.length === 0 ? (body[0] as '"' | "'") : '';
        return before + this.formatAliasValue(alias, style, inline) + after;
    }

    /**
     * An alias as it is written in front matter, so that reading it gives the alias back:
     * plain where YAML reads a plain value as this text, otherwise in quotes. `'90s Music`,
     * `[Draft] Plan`, `"Quoted"` and `Note: one` all need quotes.
     *
     * @param style - The quotes the value has now (`"` or `'`), or '' for none.
     * @param inline - Whether the value is an item of an inline array, where `,[]{}` end it.
     */
    private formatAliasValue(alias: string, style: '' | '"' | "'", inline: boolean): string {
        if (style === '"') {
            return `"${alias.replace(/[\\"]/g, '\\$&')}"`;
        }
        const plain = style === ''
            && alias.length > 0
            && alias === alias.trim()
            && !/^[\[\]{},"'#&*!|>%@`]/.test(alias)
            && !/^[-?:](\s|$)/.test(alias)
            && !/:(\s|$)|\s#/.test(alias)
            && !(inline && /[,[\]{}]/.test(alias));
        return plain ? alias : `'${alias.replace(/'/g, "''")}'`;
    }

    /**
     * Merge two markdown documents, combining front matter and appending bodies.
     *
     * - Front matter is merged at the raw YAML line level so unknown/custom
     *   properties are preserved.
     * - Target properties take priority when both documents define the same key.
     * - Aliases are merged and deduplicated (case-sensitive).
     * - The source body is appended after the target body, separated by a blank line.
     * - The merged document has the target's line endings.
     *
     * @param targetContent - The authoritative document content (priority for overlapping keys).
     * @param sourceContent - The document being merged in.
     * @returns The merged document content as a single string.
     */
    mergeDocuments(targetContent: string, sourceContent: string): string {
        const merged = this.mergeWithLf(targetContent, sourceContent);
        // The merged document keeps the target's line endings, or the source's when the target has none
        const sample = targetContent.includes('\n') ? targetContent : sourceContent;
        return sample.includes('\r\n') ? merged.replace(/\r?\n/g, '\r\n') : merged;
    }

    private mergeWithLf(targetContent: string, sourceContent: string): string {
        const targetFm = this.extractFrontMatter(targetContent);
        const sourceFm = this.extractFrontMatter(sourceContent);
        const targetBody = this.stripFrontMatter(targetContent).replace(/\r\n/g, '\n');
        const sourceBody = this.stripFrontMatter(sourceContent).replace(/\r\n/g, '\n');

        let mergedFrontMatter: string | null = null;

        if (targetFm !== null && sourceFm !== null) {
            mergedFrontMatter = this.mergeFrontMatterBlocks(targetFm, sourceFm);
        } else if (targetFm !== null) {
            mergedFrontMatter = targetFm;
        } else if (sourceFm !== null) {
            mergedFrontMatter = sourceFm;
        }

        // Build merged body: target body + blank line + source body
        const trimmedTargetBody = targetBody.replace(/^\n+/, '').replace(/\n+$/, '');
        const trimmedSourceBody = sourceBody.replace(/^\n+/, '').replace(/\n+$/, '');
        let mergedBody: string;
        if (trimmedTargetBody.length > 0 && trimmedSourceBody.length > 0) {
            mergedBody = trimmedTargetBody + '\n\n' + trimmedSourceBody;
        } else if (trimmedTargetBody.length > 0) {
            mergedBody = trimmedTargetBody;
        } else {
            mergedBody = trimmedSourceBody;
        }

        if (mergedFrontMatter !== null) {
            return '---\n' + mergedFrontMatter + '\n---\n\n' + mergedBody;
        }
        return mergedBody;
    }

    /**
     * Merge two raw front matter blocks (without --- fences).
     * Target keys take priority. Source-only keys are appended.
     * Aliases are merged and deduplicated.
     */
    private mergeFrontMatterBlocks(targetFm: string, sourceFm: string): string {
        const targetEntries = this.parseFrontMatterEntries(targetFm);
        const sourceEntries = this.parseFrontMatterEntries(sourceFm);

        // Determine which source keys are missing from target
        const targetKeys = new Set(targetEntries.map(e => e.key));
        const sourceOnlyEntries = sourceEntries.filter(e => e.key !== 'aliases' && !targetKeys.has(e.key));

        // Handle aliases specially: merge and dedupe
        const targetAliases = this.parseAliasesFromFrontMatter(targetFm);
        const sourceAliases = this.parseAliasesFromFrontMatter(sourceFm);
        const hasTargetAliases = targetKeys.has('aliases');
        const hasSourceAliases = sourceEntries.some(e => e.key === 'aliases');

        // Start with the target front matter lines
        const resultLines = targetFm.split(/\r?\n/);

        // Append source-only entries
        for (const entry of sourceOnlyEntries) {
            resultLines.push(...entry.lines);
        }

        // Merge aliases if source has any that target doesn't
        if (hasSourceAliases && sourceAliases.length > 0) {
            const mergedAliases = [...targetAliases];
            for (const alias of sourceAliases) {
                if (!mergedAliases.includes(alias)) {
                    mergedAliases.push(alias);
                }
            }

            if (hasTargetAliases) {
                // Replace existing alias block in result
                this.replaceAliasBlock(resultLines, mergedAliases);
            } else {
                // Append alias block
                resultLines.push('aliases:');
                for (const alias of mergedAliases) {
                    resultLines.push(`  - ${this.formatAliasValue(alias, '', false)}`);
                }
            }
        }

        return resultLines.join('\n');
    }

    /**
     * Parse front matter into entries: each entry has a key and its raw lines. The lines after
     * a key line, up to the next key line, belong to it: list items (indented or not), the text
     * of a longer value, comments.
     */
    private parseFrontMatterEntries(frontMatter: string): { key: string; lines: string[] }[] {
        const lines = frontMatter.split(/\r?\n/);
        const entries: { key: string; lines: string[] }[] = [];

        for (const line of lines) {
            const key = this.keyOf(line);
            if (key !== null) {
                entries.push({ key, lines: [line] });
            } else if (entries.length > 0) {
                entries[entries.length - 1].lines.push(line);
            }
        }

        return entries;
    }

    /**
     * Replace the alias block in a set of front matter lines with merged aliases.
     * Outputs list-style format.
     */
    private replaceAliasBlock(lines: string[], mergedAliases: string[]): void {
        // Find alias key line
        let aliasStart = -1;
        for (let i = 0; i < lines.length; i++) {
            if (this.keyOf(lines[i]) === 'aliases') {
                aliasStart = i;
                break;
            }
        }
        if (aliasStart === -1) { return; }

        // Find end of alias block: its list items, indented or not, and other indented lines
        let aliasEnd = aliasStart + 1;
        while (aliasEnd < lines.length && (/^\s+/.test(lines[aliasEnd]) || FrontMatterService.LIST_ITEM.test(lines[aliasEnd]))) {
            aliasEnd++;
        }

        // Build replacement lines
        const replacementLines = ['aliases:'];
        for (const alias of mergedAliases) {
            replacementLines.push(`  - ${this.formatAliasValue(alias, '', false)}`);
        }

        lines.splice(aliasStart, aliasEnd - aliasStart, ...replacementLines);
    }
}
