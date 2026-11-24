/**
 * The heading of a blog post, and the body without it. A post that starts with a level-1 heading
 * has it moved to the layout's heading place, with its id, so the title is not shown twice. Any
 * other post gets one from its title, which the caller has escaped.
 */
export function liftPostHeading(body: string, title: string): { heading: string; body: string } {
    const own = /^\s*<h1((?:\s[^>]*)?)>([\s\S]*?)<\/h1>\n?/.exec(body);
    if (!own) { return { heading: `<h1 class="post-title">${title}</h1>`, body }; }
    return { heading: `<h1${own[1]} class="post-title">${own[2]}</h1>`, body: body.slice(own[0].length) };
}
