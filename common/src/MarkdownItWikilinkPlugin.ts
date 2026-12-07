import { WikilinkService } from './WikilinkService.js';

/**
 * Resolver function that maps a wikilink page filename to a relative
 * href for use in the markdown preview.
 *
 * @param pageFileName — Sanitised page filename (without extension)
 * @param env — The markdown-it render environment (may contain currentDocument)
 * @returns A relative href string (e.g. "My%20Page.md" or "../archive/Topic.md")
 */
export type WikilinkResolverFn = (pageFileName: string, env: Record<string, any>) => string;

/**
 * markdown-it plugin that transforms `[[wikilinks]]` into clickable `<a>` links
 * in VS Code's markdown preview.
 *
 * Uses an inline rule that detects `[[...]]` patterns before the standard
 * markdown link parser runs. This prevents markdown formatting inside wikilinks
 * from being processed (e.g. `[[Page **Name**]]` is treated as a single link).
 *
 * Supports nested wikilinks: `[[Outer [[Inner]] text]]` produces three adjacent
 * links, each navigating to the correct target. Bracket delimiters (`[[`, `]]`)
 * are stripped from display text.
 *
 * @param md - The markdown-it instance to extend
 * @param options - Plugin options including the wikilink parser and link resolver
 */
export function wikilinkPlugin(
    md: any,
    options: { wikilinkService: WikilinkService; resolver: WikilinkResolverFn },
): void {
    md.inline.ruler.before('link', 'wikilink', (state: any, silent: boolean) => {
        return wikilinkInlineRule(state, silent, options.wikilinkService, options.resolver);
    });
}

/**
 * markdown-it inline rule that detects `[[...]]` patterns and emits link tokens.
 *
 * When `silent` is true the rule reports whether it matches and moves past the match, with no
 * token output. When false, it produces `link_open` / `text` / `link_close` token sequences
 * for each non-overlapping segment of the wikilink — handling nesting correctly.
 */
function wikilinkInlineRule(
    state: any,
    silent: boolean,
    wikilinkService: WikilinkService,
    resolver: WikilinkResolverFn,
): boolean {
    const src: string = state.src;
    const pos: number = state.pos;
    const max: number = state.posMax;

    // Need at least [[x]] — 5 characters
    if (pos + 4 >= max) return false;

    // Quick bail: current position must start with [[
    if (src.charCodeAt(pos) !== 0x5B /* [ */ || src.charCodeAt(pos + 1) !== 0x5B /* [ */) {
        return false;
    }

    // Respect max nesting level
    if (state.level >= state.md.options.maxNesting) return false;

    // Scan for the matching ]] at the outermost nesting level
    const endPos = findOutermostClose(src, pos, max);
    if (endPos === -1) return false;

    // Parse the wikilink text using the full parser
    const fullText = src.substring(pos, endPos + 1);
    const wikilinks = wikilinkService.extractWikilinks(fullText, false, false);
    if (wikilinks.length === 0) return false;

    // The text each segment shows. A wikilink that shows nothing, such as `[[]]`, is not a link:
    // it stays as the text it is.
    const shown = wikilinkService.computeLinkSegments(wikilinks)
        .map(segment => ({ segment, displayText: stripBrackets(fullText.substring(segment.startOffset, segment.endOffset)) }))
        .filter(part => part.displayText.length > 0);
    if (shown.length === 0) return false;

    // In silent mode markdown-it is skipping over a token (inside a link label, say) and wants
    // no tokens, but the rule must still move past what it matched: returning true with the
    // position unchanged makes markdown-it throw.
    if (!silent) {
        for (const { segment, displayText } of shown) {
            const href = resolver(segment.wikilink.pageFileName, state.env ?? {});

            const linkOpen = state.push('link_open', 'a', 1);
            linkOpen.attrs = [['href', href], ['class', 'wikilink']];
            linkOpen.markup = '[[';

            const text = state.push('text', '', 0);
            text.content = displayText;

            const linkClose = state.push('link_close', 'a', -1);
            linkClose.markup = ']]';
        }
    }

    state.pos = endPos + 1;
    return true;
}

/**
 * What earlier scans of one source text found: for each `[[` a scan passed, where it closes, or
 * -1 when it never does. A scan that meets a `[[` it knows jumps to its end, so a text of many
 * unclosed `[[` is read once and not once for each of them. Kept for the last text only, by the
 * end position the scan was given (markdown-it narrows it while it reads a link's label).
 */
let scanned: { src: string; closes: Map<number, Map<number, number>> } | undefined;

/**
 * Scan forward from an opening `[[` to find the matching `]]` at the same
 * nesting depth. Handles nested `[[...]]` pairs correctly.
 *
 * @param src - Source text
 * @param pos - Position of the first `[` of the opening `[[`
 * @param max - Maximum position to scan (exclusive, typically src.length)
 * @returns Position of the last `]` of the closing `]]`, or -1 if not found
 */
function findOutermostClose(src: string, pos: number, max: number): number {
    if (scanned?.src !== src) {
        scanned = { src, closes: new Map() };
    }
    let closes = scanned.closes.get(max);
    if (!closes) {
        closes = new Map();
        scanned.closes.set(max, closes);
    }
    const known = closes.get(pos);
    if (known !== undefined) return known;

    // The `[[` still open, innermost last
    const open: number[] = [];
    let i = pos;

    while (i < max) {
        if (i + 1 < max && src.charCodeAt(i) === 0x5B && src.charCodeAt(i + 1) === 0x5B) {
            const close = closes.get(i);
            if (close === -1) {
                break; // This one never closes, so neither does anything opened before it
            }
            if (close !== undefined) {
                i = close + 1;
                continue;
            }
            open.push(i);
            i += 2;
        } else if (i + 1 < max && src.charCodeAt(i) === 0x5D && src.charCodeAt(i + 1) === 0x5D) {
            closes.set(open.pop()!, i + 1);
            if (open.length === 0) {
                return i + 1; // Position of the last ]
            }
            i += 2;
        } else {
            i++;
        }
    }

    for (const start of open) {
        closes.set(start, -1);
    }
    return -1;
}

/**
 * Strip leading `[[` pairs and trailing `]]` pairs from a segment's display text.
 *
 * Handles all nesting levels:
 * - `[[My Page]]`  → `My Page`
 * - `[[Outer `     → `Outer `
 * - ` text]]`      → ` text`
 * - `[[Inner]]`    → `Inner`
 * - `[[[[Deep]]]]` → `Deep`
 */
export function stripBrackets(text: string): string {
    let start = 0;
    while (start + 1 < text.length && text[start] === '[' && text[start + 1] === '[') {
        start += 2;
    }
    let end = text.length;
    while (end - 2 >= start && text[end - 1] === ']' && text[end - 2] === ']') {
        end -= 2;
    }
    return text.substring(start, end);
}
