/**
 * The heading of a blog post, and the body without it. A post that starts with a level-1 heading
 * has it moved to the layout's heading place, with its id, so the title is not shown twice. Any
 * other post gets one from its title, which the caller has escaped.
 *
 * Comments and white space may come before the heading: the comments stay in the body.
 */
export function liftPostHeading(body: string, title: string): { heading: string; body: string } {
    const start = afterCommentsAndSpace(body);
    const own = /^<h1((?:\s[^>]*)?)>([\s\S]*?)<\/h1>\n?/.exec(body.slice(start));
    if (!own) { return { heading: `<h1 class="post-title">${title}</h1>`, body }; }
    return {
        heading: `<h1${withPostTitleClass(own[1]!)}>${own[2]}</h1>`,
        body: body.slice(0, start).trimStart() + body.slice(start + own[0].length),
    };
}

/** The position after the comments and white space a text starts with. */
function afterCommentsAndSpace(html: string): number {
    let at = 0;
    for (;;) {
        while (at < html.length && /\s/.test(html[at]!)) { at++; }
        if (!html.startsWith('<!--', at)) { return at; }
        const end = html.indexOf('-->', at + 4);
        if (end === -1) { return at; }
        at = end + 3;
    }
}

/**
 * The attributes of a heading with the class `post-title`: added to the class the heading has,
 * or as a class attribute when it has none. An element with two class attributes keeps only
 * the first, so the layout's style would be lost on a heading written as `<h1 class="x">`.
 */
function withPostTitleClass(attributes: string): string {
    const attribute = /\s+([^\s=>"']+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
    let match: RegExpExecArray | null;
    while ((match = attribute.exec(attributes)) !== null) {
        if (match[1]!.toLowerCase() !== 'class') { continue; }
        const written = match[2] ?? '';
        const value = /^["']/.test(written) ? written.slice(1, -1) : written;
        const merged = `${value} post-title`.trim().replace(/"/g, '&quot;');
        return `${attributes.slice(0, match.index)} class="${merged}"${attributes.slice(match.index + match[0].length)}`;
    }
    return `${attributes} class="post-title"`;
}
