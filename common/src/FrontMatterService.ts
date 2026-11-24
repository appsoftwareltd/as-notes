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
        if (lines.length === 0 || lines[0].trim() !== '---') {
            return null;
        }

        // Find the closing ---
        for (let i = 1; i < lines.length; i++) {
            if (lines[i].trim() === '---') {
                // Return the block between the fences (exclusive of the --- lines)
                return lines.slice(1, i).join('\n');
            }
        }

        return null; // No closing fence found
    }

    /**
     * Strip the front matter block from markdown content.
     * Returns the content after the closing `---` fence.
     * If no front matter exists, returns the original content unchanged.
     */
    stripFrontMatter(content: string): string {
        const lines = content.split(/\r?\n/);
        if (lines.length === 0 || lines[0].trim() !== '---') {
            return content;
        }

        for (let i = 1; i < lines.length; i++) {
            if (lines[i].trim() === '---') {
                // Return everything after the closing fence
                return lines.slice(i + 1).join('\n');
            }
        }

        return content; // No closing fence found, return as-is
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
        const lines = frontMatter.split(/\r?\n/);

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            // Match top-level key: value pairs (not indented list items)
            const kvMatch = line.match(/^(\w[\w-]*)\s*:\s*(.*)/);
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
        const lines = frontMatter.split(/\r?\n/);

        // Find the aliases: line
        let aliasLineIndex = -1;
        let aliasLineContent = '';
        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(/^aliases\s*:\s*(.*)/);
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

        // List style: collect subsequent indented `- item` lines
        return this.parseListItems(lines, lineIndex + 1);
    }

    /**
     * Parse an inline array like `[Alias One, Alias Two]`.
     */
    private parseInlineArray(value: string): string[] {
        // Remove surrounding brackets
        const inner = value.replace(/^\[/, '').replace(/\]$/, '');
        if (inner.trim().length === 0) {
            return [];
        }

        return inner
            .split(',')
            .map(item => this.cleanAliasValue(item.trim()))
            .filter((item): item is string => item !== null && item.length > 0);
    }

    /**
     * Parse list-style items starting from the given line index.
     * Collects lines matching `  - value` until a non-list line is hit.
     */
    private parseListItems(lines: string[], startIndex: number): string[] {
        const aliases: string[] = [];

        for (let i = startIndex; i < lines.length; i++) {
            const match = lines[i].match(/^\s+-\s+(.*)/);
            if (!match) {
                break; // End of list
            }
            const cleaned = this.cleanAliasValue(match[1].trim());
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
        let cleaned = value.replace(/^["']|["']$/g, '');
        // Strip any [[ or ]] bracket syntax
        cleaned = cleaned.replace(/\[\[|\]\]/g, '');
        cleaned = cleaned.trim();
        return cleaned.length > 0 ? cleaned : null;
    }

    /**
     * Parse a boolean value from a YAML string.
     * Recognises `true`, `false`, `yes`, `no` (case-insensitive).
     */
    private parseBooleanValue(value: string): boolean | undefined {
        const lower = value.toLowerCase();
        if (lower === 'true' || lower === 'yes') {
            return true;
        }
        if (lower === 'false' || lower === 'no') {
            return false;
        }
        return undefined;
    }

    /**
     * Parse a string value, stripping surrounding quotes.
     */
    private parseStringValue(value: string): string | undefined {
        if (value.length === 0) {
            return undefined;
        }
        // Strip surrounding quotes (single or double)
        return value.replace(/^["']|["']$/g, '').trim() || undefined;
    }

    /**
     * Parse a numeric value.
     */
    private parseNumberValue(value: string): number | undefined {
        const num = Number(value);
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
        if (lines.length === 0 || lines[0].trim() !== '---') {
            return null;
        }

        // Find closing fence
        let closingIndex = -1;
        for (let i = 1; i < lines.length; i++) {
            if (lines[i].trim() === '---') {
                closingIndex = i;
                break;
            }
        }
        if (closingIndex === -1) {
            return null;
        }

        // Find the aliases: line within the front matter
        let aliasLineIndex = -1;
        for (let i = 1; i < closingIndex; i++) {
            if (lines[i].match(/^aliases\s*:/)) {
                aliasLineIndex = i;
                break;
            }
        }
        if (aliasLineIndex === -1) {
            return null;
        }

        const [, key, value, tail] = lines[aliasLineIndex].match(/^(aliases\s*:\s*)(.*?)(\s*)$/)!;

        // Inline array format: aliases: [Alias One, Alias Two]
        if (value.startsWith('[')) {
            const closing = value.endsWith(']') ? ']' : '';
            const items = value.slice(1, value.length - closing.length).split(',');
            const at = items.findIndex(item => this.cleanAliasValue(item.trim()) === oldAlias);
            if (at === -1) {
                return null; // oldAlias not found
            }
            if (newAlias.includes(',')) {
                const aliases = this.parseInlineArray(value);
                const list = aliases.map(alias => `  - ${alias === oldAlias ? newAlias : alias}${tail}`);
                lines.splice(aliasLineIndex, 1, `aliases:${tail}`, ...list);
                return lines.join('\n');
            }
            items[at] = this.replaceAliasValue(items[at], newAlias);
            lines[aliasLineIndex] = `${key}[${items.join(',')}${closing}${tail}`;
            return lines.join('\n');
        }

        // Single inline value: aliases: Some Alias
        if (value.length > 0) {
            if (this.cleanAliasValue(value) !== oldAlias) {
                return null;
            }
            lines[aliasLineIndex] = key + this.replaceAliasValue(value, newAlias) + tail;
            return lines.join('\n');
        }

        // List style: find the matching `- oldAlias` line
        for (let i = aliasLineIndex + 1; i < closingIndex; i++) {
            const match = lines[i].match(/^(\s+-\s+)(.*?)(\s*)$/);
            if (!match) {
                break;
            }
            if (this.cleanAliasValue(match[2]) === oldAlias) {
                lines[i] = match[1] + newAlias + match[3];
                return lines.join('\n');
            }
        }

        return null; // alias not found
    }

    /** Put a new alias in place of a raw value, keeping the spaces and quotes around it. */
    private replaceAliasValue(raw: string, alias: string): string {
        const [, before, , after] = raw.match(/^(\s*["']?)(.*?)(["']?\s*)$/)!;
        return before + alias + after;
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
                    resultLines.push(`  - ${alias}`);
                }
            }
        }

        return resultLines.join('\n');
    }

    /**
     * Parse front matter into entries: each entry has a key and its raw lines
     * (including any indented continuation lines like list items).
     */
    private parseFrontMatterEntries(frontMatter: string): { key: string; lines: string[] }[] {
        const lines = frontMatter.split(/\r?\n/);
        const entries: { key: string; lines: string[] }[] = [];

        for (let i = 0; i < lines.length; i++) {
            const kvMatch = lines[i].match(/^(\w[\w-]*)\s*:/);
            if (kvMatch) {
                const key = kvMatch[1].toLowerCase();
                const entryLines = [lines[i]];
                // Collect indented continuation lines (list items, etc.)
                while (i + 1 < lines.length && /^\s+/.test(lines[i + 1]) && !lines[i + 1].match(/^(\w[\w-]*)\s*:/)) {
                    i++;
                    entryLines.push(lines[i]);
                }
                entries.push({ key, lines: entryLines });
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
            if (lines[i].match(/^aliases\s*:/)) {
                aliasStart = i;
                break;
            }
        }
        if (aliasStart === -1) { return; }

        // Find end of alias block (next top-level key or end)
        let aliasEnd = aliasStart + 1;
        while (aliasEnd < lines.length && /^\s+/.test(lines[aliasEnd])) {
            aliasEnd++;
        }

        // Build replacement lines
        const replacementLines = ['aliases:'];
        for (const alias of mergedAliases) {
            replacementLines.push(`  - ${alias}`);
        }

        lines.splice(aliasStart, aliasEnd - aliasStart, ...replacementLines);
    }
}
