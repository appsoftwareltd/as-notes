/** How much of a page is read for its excerpt, after headings and code blocks are taken out. */
const EXCERPT_SOURCE_LIMIT = 20_000;

/**
 * Extract a plain-text excerpt from markdown content (front matter already stripped).
 * Strips headings, images, links (keeps text), code fences, HTML tags, and leading bullets.
 * Returns the first `maxLength` characters followed by "…" if truncated.
 *
 * Only the start of the page is read. The patterns below look ahead from every `[` and `<` for
 * the bracket that closes it, so a long page with many that never close took seconds; an
 * excerpt needs a few hundred characters.
 */
export function extractExcerpt(markdown: string, maxLength = 200): string {
    const text = markdown
        .replace(/^#+\s+.*/gm, '')            // remove headings
        .replace(/```[\s\S]*?```/g, '')        // remove fenced code
        .slice(0, EXCERPT_SOURCE_LIMIT)
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')  // remove images
        .replace(/\[[^\]]*\]\([^)]*\)/g, (m) => m.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')) // links → text
        .replace(/`[^`]+`/g, '')               // remove inline code
        .replace(/<[^>]+>/g, '')               // remove HTML tags
        .replace(/^\s*[-*]\s+/gm, '')          // remove list markers
        .replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1') // wikilinks → text
        .replace(/[*_~]+/g, '')                // remove emphasis markers
        .replace(/\n{2,}/g, ' ')               // collapse blank lines to space
        .replace(/\n/g, ' ')                   // remaining newlines to space
        .trim();
    if (!text) return '';
    if (text.length <= maxLength) return text;
    // Truncate at last word boundary before maxLength
    const truncated = text.substring(0, maxLength);
    const lastSpace = truncated.lastIndexOf(' ');
    return (lastSpace > maxLength * 0.5 ? truncated.substring(0, lastSpace) : truncated) + '…';
}
