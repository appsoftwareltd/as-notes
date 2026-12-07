import type { MarkdownIt as Markdown } from 'markdown-it';

/** The headings a table of contents lists: levels 2 to 4 that have an id. */
const TOC_HEADING = /<h([2-4])\b[^>]*\sid="([^"]*)"[^>]*>([\s\S]*?)<\/h[2-4]>/gi;

/**
 * Generate a table of contents from headings in HTML.
 *
 * The text of an entry is the heading's own HTML without its tags. It is already escaped, so
 * it is written as it is: escaping it again showed `A & B` as `A &amp; B`.
 */
export function generateToc(html: string): string {
    const items: { level: number; id: string; text: string }[] = [];
    let match: RegExpExecArray | null;
    TOC_HEADING.lastIndex = 0;
    while ((match = TOC_HEADING.exec(html)) !== null) {
        // What is left of a tag that was cut short must not open one
        const text = match[3]!.replace(/<[^>]+>/g, '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        items.push({ level: parseInt(match[1]!), id: match[2]!, text });
    }

    if (items.length === 0) return '';

    const lines = ['    <nav class="toc">', '      <details open>', '        <summary>Contents</summary>', '        <ul>'];
    for (const item of items) {
        const indent = '          '.repeat(item.level - 1);
        lines.push(`${indent}<li><a href="#${item.id}">${item.text}</a></li>`);
    }
    lines.push('        </ul>', '      </details>', '    </nav>');
    return lines.join('\n');
}

/** The id a heading gets from its text: its letters and digits in lower case, joined by hyphens. */
export function headingSlug(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
}

/**
 * Auto-add heading IDs for TOC linking.
 *
 * Every heading gets an id, and no two headings of a page get the same one: a second heading
 * with the same text gets `-1` after its id, a third `-2`. A heading whose text has no letter or
 * digit (in any script) is `section`. The ids given so far are kept in the render environment,
 * so each call of `render` starts again.
 */
export function addHeadingIds(md: Markdown): void {
    const originalHeadingOpen = md.renderer.rules.heading_open;
    md.renderer.rules.heading_open = function (tokens, idx, options, env, self) {
        const token = tokens[idx]!;
        // Get the text content from the next inline token
        const inlineToken = tokens[idx + 1];
        if (inlineToken && inlineToken.children) {
            // A heading written over two lines has a line break between its words
            const text = inlineToken.children
                .filter(t => t.type === 'text' || t.type === 'code_inline' || t.type === 'softbreak' || t.type === 'hardbreak')
                .map(t => (t.type === 'softbreak' || t.type === 'hardbreak' ? ' ' : t.content))
                .join('');
            const scope = (env ?? {}) as { headingIds?: Set<string> };
            const used = (scope.headingIds ??= new Set<string>());
            const base = headingSlug(text) || 'section';
            let id = base;
            for (let n = 1; used.has(id); n++) {
                id = `${base}-${n}`;
            }
            used.add(id);
            token.attrSet('id', id);
        }
        if (originalHeadingOpen) {
            return originalHeadingOpen(tokens, idx, options, env, self);
        }
        return self.renderToken(tokens, idx, options);
    };
}
