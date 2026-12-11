import * as fs from 'fs';
import * as path from 'path';
import MarkdownIt, { type MarkdownIt as Markdown } from 'markdown-it';
import { Wikilink, WikilinkService, wikilinkPlugin, FrontMatterService, type FrontMatterFields, type WikilinkResolverFn } from 'as-notes-common';
import { FileResolver, slugify, type PageEntry } from './FileResolver.js';
import { taskTagPlugin } from './TaskTagPlugin.js';
import { mermaidPlugin } from './MermaidPlugin.js';
import { mathPlugin } from './MathPlugin.js';
import { fillTemplate } from './fillTemplate.js';
import { liftPostHeading } from './postHeading.js';
import { imageSizePlugin } from './ImageSizePlugin.js';
import { escapeHtml, unescapeHtml } from './html.js';
import { DEFAULT_EXCLUDES, HelpRequested, PublishError, parseArgs, type CliArgs } from './args.js';
import { OutputPlan, checkFolders, isSameFolder } from './outputs.js';
import { discoverAssetRefs, encodePath, isLocalRef, resolveAsset, rewriteAssetPaths, type AssetRef } from './assets.js';
import { addHeadingIds, generateToc } from './toc.js';
import { extractExcerpt } from './excerpt.js';

interface ScannedFile {
    /** Path relative to the input root (e.g. 'notes/My Page.md') */
    relativePath: string;
    /** Filename only (e.g. 'My Page.md') */
    filename: string;
}

/** Whether a file name is a markdown note: `.md` in any case, and not an encrypted `.enc.md`. */
function isMarkdownName(name: string): boolean {
    const lower = name.toLowerCase();
    return lower.endsWith('.md') && !lower.endsWith('.enc.md');
}

/**
 * The markdown files under a folder, in the order of their file names.
 *
 * Not read: the folders in `excludeDirs` and the default excludes, by name at any depth; folders
 * whose name starts with a dot (`.trash`, `.obsidian`, `.git`), which hold what a person does not
 * mean to publish; the folder `skipDir` (the output folder, when it is inside the input); and
 * encrypted `.enc.md` files. A symbolic link is not followed: `skipped` says which were passed.
 */
function scanMarkdownFiles(dir: string, excludeDirs: string[] = [], skipDir?: string, skipped: string[] = []): ScannedFile[] {
    const allExcludes = new Set([...DEFAULT_EXCLUDES, ...excludeDirs].map(d => d.toLowerCase()));
    const results: ScannedFile[] = [];

    function walk(currentDir: string, relativePrefix: string): void {
        const entries = fs.readdirSync(currentDir, { withFileTypes: true });
        for (const entry of entries) {
            const relativePath = relativePrefix ? relativePrefix + '/' + entry.name : entry.name;
            if (entry.isDirectory()) {
                const fullPath = path.join(currentDir, entry.name);
                if (!allExcludes.has(entry.name.toLowerCase()) && !entry.name.startsWith('.') && !(skipDir && isSameFolder(fullPath, skipDir))) {
                    walk(fullPath, relativePath);
                }
            } else if (entry.isFile() && isMarkdownName(entry.name)) {
                results.push({ relativePath, filename: entry.name });
            } else if (entry.isSymbolicLink() && isMarkdownName(entry.name)) {
                skipped.push(relativePath);
            }
        }
    }

    walk(dir, '');
    results.sort((a, b) => a.filename.localeCompare(b.filename) || (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
    return results;
}

function stripBrackets(text: string): string {
    return text.replace(/\[\[|\]\]/g, '');
}

/** Turns a path under the output root into the address a page uses for it. */
type Link = (target: string) => string;

/**
 * The addresses a page at `from` (a path under the output root) uses for the files of the site.
 * With a base URL every address starts with it. Without one, addresses are relative to the
 * page's own folder, so a page in a subfolder reaches the stylesheet with `../`.
 */
function linkFrom(from: string, baseUrl: string): Link {
    if (baseUrl) {
        return target => `${baseUrl}/${target}`;
    }
    const folder = path.posix.dirname(from);
    return target => (folder === '.' ? target : path.posix.relative(folder, target));
}

/** Prepend the base URL to the relative `.html` links of rendered markdown (they come out as e.g. "my-page.html"). */
function withBaseUrl(html: string, baseUrl: string): string {
    if (!baseUrl) return html;
    return html.replace(/href="([^"]*\.html(?:#[^"]*)?)"/g, (match, href) => {
        // Only rewrite relative hrefs (not absolute URLs)
        if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('/')) {
            return match;
        }
        return `href="${baseUrl}/${href}"`;
    });
}

/** What the wikilink resolver is told about the page being rendered. */
interface RenderEnv {
    [key: string | symbol]: unknown;
    /** The page's path under the output root. Links are made relative to its folder. */
    from: string;
    /** Collects the names the page links to. */
    linked?: Set<string>;
    /** A name that leads to a given file whatever the pages are: the page a nav entry is for. */
    self?: { name: string; target: string; used?: boolean };
}

/** Render a page name as wikilink-aware HTML. Names containing [[ ]] are
 *  rendered through markdown-it so nested wikilinks produce separate <a> tags.
 *
 *  The outer link leads to the page itself (`target`, a path under the output root), also when
 *  the text is the page's title and not its file name: `title: Notes on [[Topic]]` on
 *  `my-page.md` links "Notes on" to my-page.html and "Topic" to the Topic page. */
function renderPageName(md: Markdown, name: string, target: string, from: string, baseUrl: string): string {
    const link = linkFrom(from, baseUrl);
    const plain = `<a href="${link(target)}">${escapeHtml(stripBrackets(name))}</a>`;
    if (!name.includes('[[')) {
        return plain;
    }
    const wikilinkText = `[[${name}]]`;
    const env: RenderEnv = { from, self: { name: new Wikilink(wikilinkText).pageFileName, target } };
    const html = withBaseUrl(md.renderInline(wikilinkText, env), baseUrl);
    // Brackets that do not pair up make no outer link: the name is then one plain link
    return env.self!.used ? html : plain;
}

function buildNav(pages: PageEntry[], currentHref: string | undefined, from: string, baseUrl: string, md: Markdown): string {
    const items = pages.map(p => {
        const isCurrent = p.href === currentHref ? ' class="nav-current"' : '';
        const rawName = p.href === 'index.html' ? 'Home' : (p.title || p.name);
        return `        <li${isCurrent}>${renderPageName(md, rawName, p.href, from, baseUrl)}</li>`;
    });

    return `    <nav class="site-nav">\n      <ul>\n${items.join('\n')}\n      </ul>\n    </nav>`;
}

/**
 * Load an HTML partial file from the includes directory.
 * Returns undefined if includesDir is not set or the file does not exist.
 */
function loadPartial(includesDir: string | undefined, filename: string): string | undefined {
    if (!includesDir) return undefined;
    const partialPath = path.join(includesDir, filename);
    if (!fs.existsSync(partialPath)) return undefined;
    return fs.readFileSync(partialPath, 'utf-8');
}

const ICON_EXTENSIONS = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif'] as const;
const RASTER_MIME: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
};

/**
 * Look for icon.svg, icon.png, icon.jpg etc. in the includes directory.
 * SVG files are returned as raw markup (for inlining).
 * Raster files are returned as an <img> tag with a base64 data URI.
 */
function loadSiteIcon(includesDir: string | undefined): string | undefined {
    if (!includesDir) return undefined;
    for (const ext of ICON_EXTENSIONS) {
        const iconPath = path.join(includesDir, `icon${ext}`);
        if (!fs.existsSync(iconPath)) continue;
        if (ext === '.svg') {
            return fs.readFileSync(iconPath, 'utf-8');
        }
        const mime = RASTER_MIME[ext];
        const data = fs.readFileSync(iconPath).toString('base64');
        return `<img src="data:${mime};base64,${data}" alt="" class="site-icon">`;
    }
    return undefined;
}

function wrapHtml(title: string, nav: string, body: string, options: {
    stylesheets?: string[];
    description?: string;
    date?: string;
    author?: string;
    image?: string;
    toc?: string;
    layout?: string;
    layoutsDir?: string;
    includesDir?: string;
    baseUrl?: string;
    homeLink?: boolean;
    heading?: boolean;
    siteTitle?: string;
} = {}): string {
    const { stylesheets = [], description, date, author, image, toc, layout = 'docs', layoutsDir, includesDir, baseUrl = '', homeLink = false, heading = false, siteTitle = '' } = options;

    const escapedTitle = escapeHtml(title);
    const headerPartial = loadPartial(includesDir, 'header.html');
    const footerPartial = loadPartial(includesDir, 'footer.html');
    const siteIconPartial = loadSiteIcon(includesDir);

    const templateVars = {
        title: escapedTitle, nav, content: body, stylesheets, description, date, author, image, toc, baseUrl,
        header: headerPartial, footer: footerPartial, homeLink, heading, siteTitle, siteIcon: siteIconPartial,
    };

    // Try user-defined layout: layoutsDir first, then includesDir (backwards compat), then built-in
    if (layoutsDir) {
        const layoutPath = path.join(layoutsDir, layout + '.html');
        if (fs.existsSync(layoutPath)) {
            return applyTemplate(fs.readFileSync(layoutPath, 'utf-8'), templateVars);
        }
    }
    if (includesDir) {
        const customLayoutPath = path.join(includesDir, layout + '.html');
        if (fs.existsSync(customLayoutPath)) {
            return applyTemplate(fs.readFileSync(customLayoutPath, 'utf-8'), templateVars);
        }
    }

    // Built-in layouts
    const builtIn = getBuiltInLayout(layout);
    return applyTemplate(builtIn, templateVars);
}

function applyTemplate(template: string, vars: {
    title: string; nav: string; content: string; stylesheets: string[];
    description?: string; date?: string; author?: string; image?: string; toc?: string; baseUrl: string;
    header?: string; footer?: string; homeLink?: boolean; heading?: boolean; siteTitle?: string; siteIcon?: string;
}): string {
    const linkTags = vars.stylesheets.length > 0
        ? '\n' + vars.stylesheets.map(s => `    <link rel="stylesheet" href="${escapeHtml(s)}">`).join('\n')
        : '';
    const metaDesc = vars.description
        ? `\n    <meta name="description" content="${escapeHtml(vars.description)}">`
        : '';
    const dateHtml = vars.date
        ? `    <time class="page-date" datetime="${escapeHtml(vars.date)}">${escapeHtml(vars.date)}</time>\n`
        : '';
    const authorHtml = vars.author
        ? `    <span class="page-author">${escapeHtml(vars.author)}</span>\n`
        : '';
    const imageHtml = vars.image
        ? `    <img class="page-image" src="${escapeHtml(vars.image)}" alt="${vars.title}">\n`
        : '';
    const tocHtml = vars.toc || '';
    const homeLinkHtml = vars.homeLink
        ? '    <nav class="blog-home-link"><a href="index.html">\u2190 Home</a></nav>\n'
        : '';
    // Only a layout that has a place for the heading takes it out of the content
    const lifted = vars.heading && template.includes('{{heading}}') ? liftPostHeading(vars.content, vars.title) : undefined;
    const headingHtml = lifted ? `    ${lifted.heading}\n` : '';
    const content = lifted?.body ?? vars.content;
    const siteTitleHtml = vars.siteTitle ? escapeHtml(vars.siteTitle) : '';
    const siteIconHtml = vars.siteIcon ?? '';

    // Process header/footer partials: wrap in semantic elements if content exists, otherwise emit HTML comments
    let headerHtml: string;
    if (vars.header) {
        // Apply token replacement within the partial itself
        const processedHeader = fillTemplate(vars.header, {
            'base-url': vars.baseUrl, title: vars.title, 'site-title': siteTitleHtml, 'site-icon': siteIconHtml,
        });
        headerHtml = `<header>\n${processedHeader}\n</header>\n`;
    } else {
        headerHtml = '<!-- header -->\n';
    }

    let footerHtml: string;
    if (vars.footer) {
        const processedFooter = fillTemplate(vars.footer, { 'base-url': vars.baseUrl, title: vars.title });
        footerHtml = `<footer>\n${processedFooter}\n</footer>\n`;
    } else {
        footerHtml = '<!-- footer -->\n';
    }

    return fillTemplate(template, {
        title: vars.title,
        heading: headingHtml,
        header: headerHtml,
        nav: vars.nav,
        'home-link': homeLinkHtml,
        content,
        stylesheets: linkTags,
        meta: metaDesc,
        date: dateHtml,
        author: authorHtml,
        image: imageHtml,
        toc: tocHtml,
        footer: footerHtml,
        'site-title': siteTitleHtml,
        'site-icon': siteIconHtml,
        'base-url': vars.baseUrl,
    });
}

function getBuiltInLayout(name: string): string {
    switch (name) {
        case 'blog':
            return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{title}}</title>{{stylesheets}}{{meta}}
</head>
<body data-layout="blog">
{{header}}    <article class="blog-post">
{{home-link}}{{heading}}{{image}}{{date}}{{author}}{{toc}}
{{content}}
    </article>
{{footer}}</body>
</html>
`;
        case 'minimal':
            return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{title}}</title>{{stylesheets}}{{meta}}
</head>
<body data-layout="minimal">
{{header}}    <article>
{{content}}
    </article>
{{footer}}</body>
</html>
`;
        case 'docs':
        default:
            return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{title}}</title>{{stylesheets}}{{meta}}
</head>
<body data-layout="docs">
{{header}}<button class="nav-toggle" aria-label="Toggle navigation">&#9776;</button>
<div class="nav-backdrop"></div>
{{nav}}
    <article class="markdown-body">
{{toc}}
{{content}}
    </article>
{{footer}}<script>
(function() {
    var btn = document.querySelector('.nav-toggle');
    var bd = document.querySelector('.nav-backdrop');
    function toggle() {
        document.body.classList.toggle('nav-open');
        btn.setAttribute('aria-expanded', document.body.classList.contains('nav-open'));
    }
    function close() {
        document.body.classList.remove('nav-open');
        btn.setAttribute('aria-expanded', 'false');
    }
    if (btn) btn.addEventListener('click', toggle);
    if (bd) bd.addEventListener('click', close);
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape') close(); });
})();
</script>
</body>
</html>
`;
    }
}

/** Read the width of an image from its file header (PNG, JPEG, GIF, WebP, BMP). */
function getImageWidth(filePath: string): number | undefined {
    try {
        const fd = fs.openSync(filePath, 'r');
        try {
            const header = Buffer.alloc(30);
            fs.readSync(fd, header, 0, 30, 0);

            // PNG: bytes 0-7 signature, IHDR chunk at byte 16 has width (4 bytes big-endian)
            if (header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4E && header[3] === 0x47) {
                return header.readUInt32BE(16);
            }

            // GIF: 'GIF8' signature, width at byte 6 (little-endian 16-bit)
            if (header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46) {
                return header.readUInt16LE(6);
            }

            // BMP: 'BM' signature, width at byte 18 (little-endian 32-bit)
            if (header[0] === 0x42 && header[1] === 0x4D) {
                return header.readInt32LE(18);
            }

            // WebP: 'RIFF' + size + 'WEBP', then VP8 chunk
            if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') {
                // Read more bytes for VP8 header parsing
                const webpBuf = Buffer.alloc(64);
                fs.readSync(fd, webpBuf, 0, 64, 0);
                const chunkType = webpBuf.toString('ascii', 12, 16);
                if (chunkType === 'VP8 ') {
                    // Lossy: width at byte 26-27 (little-endian, 14-bit)
                    return webpBuf.readUInt16LE(26) & 0x3FFF;
                } else if (chunkType === 'VP8L') {
                    // Lossless: 1 byte signature at 21, then 14-bit width at bits 0-13
                    const bits = webpBuf.readUInt32LE(21);
                    return (bits & 0x3FFF) + 1;
                } else if (chunkType === 'VP8X') {
                    // Extended: canvas width at bytes 24-26 (24-bit little-endian + 1)
                    return (webpBuf[24] | (webpBuf[25] << 8) | (webpBuf[26] << 16)) + 1;
                }
                return undefined;
            }

            // JPEG: 0xFFD8 signature, scan for SOF markers
            if (header[0] === 0xFF && header[1] === 0xD8) {
                const stat = fs.fstatSync(fd);
                const size = Math.min(stat.size, 65536);
                const buf = Buffer.alloc(size);
                fs.readSync(fd, buf, 0, size, 0);
                let offset = 2;
                while (offset + 9 < size) {
                    if (buf[offset] !== 0xFF) break;
                    const marker = buf[offset + 1];
                    // SOF0-SOF3, SOF5-SOF7, SOF9-SOF11, SOF13-SOF15
                    if ((marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) ||
                        (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF)) {
                        return buf.readUInt16BE(offset + 7);
                    }
                    const segLen = buf.readUInt16BE(offset + 2);
                    offset += 2 + segLen;
                }
            }
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        // File not found or unreadable - return undefined
    }
    return undefined;
}

/**
 * Retina markdown-it plugin: sizes the images of a page for high-DPI displays when `retina` is
 * on for the page (its own front matter setting, or the global one), and any image marked
 * with {.retina} in its alt text whatever the setting.
 */
function retinaPlugin(md: Markdown, opts: { retina: boolean; pageDir: string }): void {
    const defaultRender = md.renderer.rules.image || function (tokens, idx, options, _env, self) {
        return self.renderToken(tokens, idx, options);
    };

    md.renderer.rules.image = function (tokens, idx, options, env, self) {
        const token = tokens[idx];
        const srcAttr = String(token.attrGet('src') ?? '');
        const altText = token.content || '';

        // Check if the alt text or surrounding content contains {.retina}
        let isRetina = opts.retina;

        // Check for {.retina} marker in alt text
        if (altText.includes('{.retina}')) {
            isRetina = true;
            const cleaned = altText.replace(/\s*\{\.retina\}\s*/g, '').trim();
            token.content = cleaned;
            // Also strip from children (markdown-it builds alt from children)
            if (token.children) {
                for (const child of token.children) {
                    if (child.content.includes('{.retina}')) {
                        child.content = child.content.replace(/\s*\{\.retina\}\s*/g, '').trim();
                    }
                }
            }
        }

        if (isRetina && isImageFile(srcAttr)) {
            token.attrSet('class', ((token.attrGet('class') || '') + ' retina').trim());

            // Auto-set width to half intrinsic width for retina display
            if (!token.attrGet('width') && !srcAttr.startsWith('http://') && !srcAttr.startsWith('https://') && !srcAttr.startsWith('data:')) {
                const absPath = resolveAsset(srcAttr, 'page.md', opts.pageDir).absSource;
                const intrinsicWidth = getImageWidth(absPath);
                if (intrinsicWidth && intrinsicWidth > 1) {
                    token.attrSet('width', String(Math.round(intrinsicWidth / 2)));
                }
            }
        }

        return defaultRender(tokens, idx, options, env, self);
    };
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.tiff', '.ico']);

function isImageFile(src: string): boolean {
    const ext = path.extname(src).toLowerCase();
    return IMAGE_EXTENSIONS.has(ext);
}

/** Generate CSS for retina images. */
function getRetinaCss(): string {
    return `
    img.retina {
        image-rendering: -webkit-optimize-contrast;
        image-rendering: crisp-edges;
    }
    img.retina[width] {
        /* When width attribute is present, retina images render at that explicit size */
    }`;
}

/**
 * Generate a blog-style index page body.
 * Shows recent posts as cards with excerpts, remaining posts from the
 * last 12 months as a simple list, then older posts grouped by year
 * under an "Archive" heading.
 */
function generateBlogIndexBody(pages: PageEntry[], baseUrl: string, recentCount: number): string {
    // Separate dated and undated posts (exclude the home page)
    const posts = pages.filter(p => p.href !== 'index.html');
    const dated = posts.filter(p => p.date).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const undated = posts.filter(p => !p.date);

    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - 1);
    const cutoffStr = cutoff.toISOString().substring(0, 10);

    const lines: string[] = [];

    // Recent posts as cards
    const recentPosts = dated.slice(0, recentCount);
    const remainingDated = dated.slice(recentCount);

    if (recentPosts.length > 0) {
        lines.push('<section class="blog-recent">');
        lines.push('<h2 id="recent-posts">Recent Posts</h2>');
        lines.push('<div class="blog-cards">');
        for (const p of recentPosts) {
            const href = baseUrl ? baseUrl + '/' + p.href : p.href;
            const title = escapeHtml(stripBrackets(p.title || p.name));
            lines.push('<div class="blog-card">');
            if (p.image) {
                // An image elsewhere keeps its address; a file of the site gets the base URL
                const imgSrc = baseUrl && isLocalRef(p.image) ? baseUrl + '/' + p.image : p.image;
                lines.push(`  <a href="${href}" class="blog-card-image"><img src="${escapeHtml(imgSrc)}" alt="${title}"></a>`);
            }
            lines.push(`  <h3><a href="${href}">${title}</a></h3>`);
            const meta: string[] = [];
            if (p.date) meta.push(`<time datetime="${escapeHtml(p.date)}">${escapeHtml(p.date)}</time>`);
            if (p.author) meta.push(`<span class="blog-card-author">${escapeHtml(p.author)}</span>`);
            if (meta.length > 0) lines.push(`  <div class="blog-card-meta">${meta.join(' · ')}</div>`);
            const blurb = p.description || p.excerpt;
            if (blurb) lines.push(`  <p class="blog-card-excerpt">${escapeHtml(blurb)}</p>`);
            lines.push('</div>');
        }
        lines.push('</div>');
        lines.push('</section>');
    }

    // Remaining posts within the last 12 months
    const recentRemaining = remainingDated.filter(p => p.date! >= cutoffStr);
    const olderPosts = remainingDated.filter(p => p.date! < cutoffStr);

    if (recentRemaining.length > 0) {
        lines.push('<section class="blog-year-posts">');
        lines.push('<h2 id="more-posts">More Posts</h2>');
        lines.push('<ul class="blog-post-list">');
        for (const p of recentRemaining) {
            const href = baseUrl ? baseUrl + '/' + p.href : p.href;
            const title = escapeHtml(stripBrackets(p.title || p.name));
            const datePart = p.date ? `<time datetime="${escapeHtml(p.date)}">${escapeHtml(p.date)}</time> - ` : '';
            lines.push(`<li>${datePart}<a href="${href}">${title}</a></li>`);
        }
        lines.push('</ul>');
        lines.push('</section>');
    }

    // Older posts grouped by year under Archive
    const archivePosts = [...olderPosts, ...undated];
    if (archivePosts.length > 0) {
        const byYear = new Map<string, PageEntry[]>();
        const undatedGroup: PageEntry[] = [];
        for (const p of archivePosts) {
            if (p.date) {
                const year = p.date.substring(0, 4);
                if (!byYear.has(year)) byYear.set(year, []);
                byYear.get(year)!.push(p);
            } else {
                undatedGroup.push(p);
            }
        }
        const years = [...byYear.keys()].sort((a, b) => b.localeCompare(a));

        lines.push('<section class="blog-archives">');
        lines.push('<h2 id="archives">Archive</h2>');
        for (const year of years) {
            lines.push(`<h3 id="archive-${year}">${year}</h3>`);
            lines.push('<ul class="blog-post-list">');
            for (const p of byYear.get(year)!) {
                const href = baseUrl ? baseUrl + '/' + p.href : p.href;
                const title = escapeHtml(stripBrackets(p.title || p.name));
                const datePart = p.date ? `<time datetime="${escapeHtml(p.date)}">${escapeHtml(p.date)}</time> - ` : '';
                lines.push(`<li>${datePart}<a href="${href}">${title}</a></li>`);
            }
            lines.push('</ul>');
        }
        if (undatedGroup.length > 0) {
            lines.push('<h3 id="archive-undated">Undated</h3>');
            lines.push('<ul class="blog-post-list">');
            for (const p of undatedGroup) {
                const href = baseUrl ? baseUrl + '/' + p.href : p.href;
                const title = escapeHtml(stripBrackets(p.title || p.name));
                lines.push(`<li><a href="${href}">${title}</a></li>`);
            }
            lines.push('</ul>');
        }
        lines.push('</section>');
    }

    return lines.join('\n');
}

function generateSitemap(pages: PageEntry[], baseUrl: string): string {
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'];
    for (const page of pages) {
        const loc = baseUrl ? `${baseUrl}/${page.href}` : page.href;
        lines.push('  <url>');
        lines.push(`    <loc>${escapeXml(loc)}</loc>`);
        if (page.date) {
            lines.push(`    <lastmod>${escapeXml(page.date)}</lastmod>`);
        }
        lines.push('  </url>');
    }
    lines.push('</urlset>');
    return lines.join('\n');
}

function generateRssFeed(pages: PageEntry[], baseUrl: string, siteTitle: string): string {
    const pagesWithDates = pages
        .filter(p => p.date)
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    const items = pagesWithDates.map(p => {
        const link = baseUrl ? `${baseUrl}/${p.href}` : p.href;
        return `    <item>
      <title>${escapeXml(p.title || p.name)}</title>
      <link>${escapeXml(link)}</link>
      ${p.description ? `<description>${escapeXml(p.description)}</description>` : ''}
      ${p.author ? `<author>${escapeXml(p.author)}</author>` : ''}
      <pubDate>${escapeXml(p.date || '')}</pubDate>
    </item>`;
    });

    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(siteTitle)}</title>
    <link>${escapeXml(baseUrl || '/')}</link>
    <description>${escapeXml(siteTitle)} RSS Feed</description>
    ${items.join('\n')}
  </channel>
</rss>`;
}

function escapeXml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/** A note that may be published. */
interface SourcePage {
    /** Path relative to the input root (e.g. 'notes/My Page.md') */
    relativePath: string;
    /** File name without `.md` */
    name: string;
    content: string;
    fields: FrontMatterFields;
    isPublic: boolean;
    /** Path under the output root, for a public page */
    href: string;
    /** The address of the front matter image, without the base URL: a path under the output root, or an address elsewhere */
    image?: string;
}

/** A markdown file of the static directory that is published. */
interface StaticPage {
    /** Path relative to the static directory */
    relativePath: string;
    name: string;
    content: string;
    fields: FrontMatterFields;
    /** Path under the output root */
    href: string;
}

/** Whether a path is a file that can be read, which a copy needs. */
function isReadableFile(filePath: string): boolean {
    try {
        if (!fs.statSync(filePath).isFile()) return false;
        fs.accessSync(filePath, fs.constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

/** Put the Mermaid script before the closing body tag of a page: the last one, as page content may show the tag as text. */
function withMermaidScript(html: string, theme: string): string {
    const mermaidTheme = theme === 'dark' ? 'dark' : 'default';
    const mermaidScript = `<script type="module">
import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@10.9.8/dist/mermaid.esm.min.mjs';
mermaid.initialize({ startOnLoad: true, theme: '${mermaidTheme}' });
</script>`;
    const at = html.toLowerCase().lastIndexOf('</body>');
    return at === -1 ? html + mermaidScript + '\n' : html.slice(0, at) + mermaidScript + '\n' + html.slice(at);
}

/** Run a step for one source file, so that a fault in it names the file. */
function converting<T>(relativePath: string, step: () => T): T {
    try {
        return step();
    } catch (err) {
        if (err instanceof PublishError) throw err;
        throw new Error(`Could not convert ${relativePath}: ${(err as Error).message}`, { cause: err });
    }
}

/** Set once the output folder is being replaced: a fault after that leaves it incomplete. */
let replacingOutput = false;

/**
 * Publish the notes. Everything is read, checked and rendered into a plan first. The output
 * folder is replaced in the last step, so a run that stops before it leaves the folder as it was.
 */
function publish(args: CliArgs): void {
    const { input, output, stylesheets, assets, exclude, defaultPublic, defaultAssets, layout, layouts, includes, theme, themes, retina, baseUrl, includeDrafts, siteTitle, recentCount, blogIndex, staticDir } = args;
    const frontMatterService = new FrontMatterService();
    const resolvedLayoutsDir = layouts ? path.resolve(layouts) : undefined;
    const resolvedThemesDir = themes ? path.resolve(themes) : undefined;
    const resolvedIncludesDir = includes ? path.resolve(includes) : undefined;

    checkFolders(input, output);

    const plan = new OutputPlan();
    let warningCount = 0;
    const warn = (message: string): void => {
        console.warn(`  [warning] ${message}`);
        warningCount++;
    };

    // Scan input for markdown files (recursive, with directory exclusion)
    // Exclude the static dir from normal page scanning (processed separately)
    const effectiveExclude = staticDir ? [...exclude, staticDir] : exclude;
    const notFollowed: string[] = [];
    const allScanned = scanMarkdownFiles(input, effectiveExclude, output, notFollowed);
    // nav.md at the root of the input is consumed for navigation, not published
    const navFile = allScanned.find(f => f.relativePath.toLowerCase() === 'nav.md');
    const scannedFiles = allScanned.filter(f => f !== navFile);
    if (scannedFiles.length === 0) {
        throw new PublishError(`No .md files found in ${input}`);
    }

    // Read front matter for each file and determine public/draft status. Each file is judged on
    // its own front matter, also when another folder holds a file of the same name.
    const unreadable: string[] = [];
    const pages: SourcePage[] = [];
    for (const scanned of scannedFiles) {
        const content = fs.readFileSync(path.join(input, scanned.relativePath), 'utf-8');
        for (const problem of frontMatterService.findUnreadableFlags(content)) {
            unreadable.push(`${scanned.relativePath}: ${problem}`);
        }
        for (const problem of frontMatterService.findUnreadableFlags(content, ['assets', 'retina'])) {
            warn(`${scanned.relativePath}: ${problem} The setting is not used for this page.`);
        }
        const fields = frontMatterService.parseFrontMatterFields(content);

        // Draft filtering (Iteration 6E)
        const isDraft = fields.draft === true && !includeDrafts;
        // AGENTS.md and CLAUDE.md at the root are written for coding agents (the AS Notes
        // extension keeps a section in each), so "public by default" does not reach them: they
        // are published only when their own front matter says `public: true`.
        const isAgentFile = /^(agents|claude)\.md$/i.test(scanned.relativePath);
        const isPublic = !isDraft && (fields.public !== undefined ? fields.public : defaultPublic && !isAgentFile);
        pages.push({ relativePath: scanned.relativePath, name: scanned.filename.replace(/\.md$/i, ''), content, fields, isPublic, href: '' });
    }

    // Scan static dir: markdown files become pages, every other file is copied as it is
    const staticDirAbsolute = staticDir ? path.join(input, staticDir) : '';
    const staticPages: StaticPage[] = [];
    const staticCopies: string[] = [];
    if (staticDir && fs.existsSync(staticDirAbsolute)) {
        const walkStatic = (dir: string, relPrefix: string): void => {
            const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            for (const entry of entries) {
                const relativePath = relPrefix ? relPrefix + '/' + entry.name : entry.name;
                if (entry.isDirectory()) {
                    walkStatic(path.join(dir, entry.name), relativePath);
                } else if (!entry.isFile()) {
                    continue;
                } else if (entry.name.toLowerCase().endsWith('.enc.md')) {
                    // Encrypted notes are never published, in the static directory either
                    console.log(`  [static] ${relativePath} skipped (encrypted)`);
                } else if (isMarkdownName(entry.name)) {
                    const content = fs.readFileSync(path.join(dir, entry.name), 'utf-8');
                    const source = `${staticDir}/${relativePath}`;
                    for (const problem of frontMatterService.findUnreadableFlags(content)) {
                        unreadable.push(`${source}: ${problem}`);
                    }
                    const fields = frontMatterService.parseFrontMatterFields(content);
                    // A static page needs no front matter, but one that says it is private or a draft is not published
                    if (fields.public === false || (fields.draft === true && !includeDrafts)) {
                        console.log(`  [static] ${relativePath} skipped (${fields.public === false ? 'public: false' : 'draft: true'})`);
                        continue;
                    }
                    staticPages.push({ relativePath, name: entry.name.replace(/\.md$/i, ''), content, fields, href: '' });
                } else {
                    staticCopies.push(relativePath);
                }
            }
        };
        walkStatic(staticDirAbsolute, '');
    }

    if (unreadable.length > 0) {
        throw new PublishError(
            'Nothing was published: these pages say whether they are public or a draft in a way that cannot be read.\n'
            + unreadable.map(line => `  ${line}`).join('\n'),
        );
    }
    if (!pages.some(p => p.isPublic)) {
        throw new PublishError('No public pages found. Use front matter `public: true` or pass --default-public.');
    }
    for (const link of notFollowed) {
        console.log(`  [skipped] ${link} (a symbolic link: links are not followed)`);
    }

    // The files of the static directory keep the paths they have there, so they are planned first.
    // What is planned after them makes way.
    const staticOutputs = new Set<string>();
    for (const relativePath of staticCopies) {
        // The file itself is the source, so an image a static page shows is this copy and not a second one
        const file = path.join(staticDirAbsolute, relativePath);
        if (!isReadableFile(file)) {
            throw new PublishError(`A file of the static directory cannot be read: ${staticDir}/${relativePath}`);
        }
        const planned = plan.add(relativePath, file, { copyFrom: file }, 'rename')!;
        staticOutputs.add(planned.toLowerCase());
        if (planned !== relativePath) {
            warn(`${staticDir}/${relativePath} is published as ${planned}: another file of the static directory has the path ${relativePath}.`);
        }
    }
    for (const page of staticPages) {
        const source = `${staticDir}/${page.relativePath}`;
        const relDir = path.posix.dirname(page.relativePath);
        const wanted = (relDir === '.' ? '' : relDir + '/') + (slugify(page.name) || 'page') + '.html';
        page.href = plan.add(wanted, source, { content: '' }, 'rename')!;
        staticOutputs.add(page.href.toLowerCase());
        if (page.href !== wanted) {
            warn(`${source} is published as ${page.href}: another file of the static directory has the path ${wanted}.`);
        }
    }

    // Copy explicit --asset files into output directory
    for (const assetPath of assets) {
        const resolvedAsset = path.resolve(assetPath);
        const assetFilename = path.basename(resolvedAsset);
        if (!isReadableFile(resolvedAsset)) {
            throw new PublishError(`Asset not found, or not a file that can be read: ${assetPath}`);
        }
        if (plan.add(assetFilename, resolvedAsset, { copyFrom: resolvedAsset }, 'skip') !== null) {
            console.log(`  [asset] ${assetFilename}`);
        } else if (staticOutputs.has(assetFilename.toLowerCase())) {
            warn(`--asset ${assetPath} is not copied: the static directory has a file of the same name, which is published.`);
        } else {
            throw new PublishError(`Two --asset files have the name ${assetFilename}, and both would be written to it. Rename one of them.`);
        }
    }

    // Auto-copy local stylesheets to output (Iteration 4E)
    // Each is a path under the output root, or an address elsewhere
    const siteStylesheets: { local?: string; address?: string }[] = [];
    for (const s of stylesheets) {
        if (s.startsWith('http://') || s.startsWith('https://')) {
            siteStylesheets.push({ address: s });
        } else {
            // Local file - copy to output and reference by filename
            const resolvedPath = path.resolve(s);
            if (isReadableFile(resolvedPath)) {
                const filename = path.basename(resolvedPath);
                // A second stylesheet of the same name from another folder gets a name of its own
                const planned = plan.add(filename, resolvedPath, { copyFrom: resolvedPath }, staticOutputs.has(filename.toLowerCase()) ? 'skip' : 'rename');
                if (planned === null) {
                    warn(`Stylesheet ${s} is not copied: the static directory has a file of the same name, which is published.`);
                }
                siteStylesheets.push({ local: planned ?? filename });
                console.log(`  [stylesheet] ${planned ?? filename}`);
            } else {
                console.warn(`  [warning] Stylesheet not found: ${s}`);
                siteStylesheets.push({ address: s });
            }
        }
    }

    // Add theme CSS if specified: custom themes directory takes precedence over built-in
    if (theme) {
        let themeCss: string | null = null;
        const themeFile = `theme-${theme}.css`;
        if (resolvedThemesDir) {
            const customThemePath = path.join(resolvedThemesDir, `${theme}.css`);
            if (fs.existsSync(customThemePath)) {
                themeCss = fs.readFileSync(customThemePath, 'utf-8');
                console.log(`  [theme] ${themeFile} (custom)`);
            }
        }
        if (!themeCss) {
            themeCss = getBuiltInThemeCss(theme);
            if (themeCss) {
                console.log(`  [theme] ${themeFile}`);
            }
        }
        if (themeCss) {
            if (plan.add(themeFile, `the ${theme} theme`, { content: themeCss }, 'skip') === null) {
                warn(`The static directory has a file ${themeFile}, which is published in place of the theme.`);
            }
            siteStylesheets.unshift({ local: themeFile });
        } else {
            console.log(`  [warning] Unknown theme: ${theme}`);
        }
    }

    // Add retina CSS if needed
    if (retina) {
        const retinaFile = 'retina.css';
        if (plan.add(retinaFile, 'the retina styles', { content: getRetinaCss() }, 'skip') === null) {
            warn(`The static directory has a file ${retinaFile}, which is published in place of the retina styles.`);
        }
        siteStylesheets.push({ local: retinaFile });
    }
    const stylesheetsFor = (link: Link): string[] => siteStylesheets.map(s => (s.local !== undefined ? link(s.local) : s.address!));

    // Pages by name. A wikilink names a page by its file name, so files of the same name in
    // different folders share one link: it leads to the first public one, in the order of their paths.
    const byName = new Map<string, SourcePage[]>();
    for (const page of pages) {
        const key = page.name.toLowerCase();
        byName.set(key, [...(byName.get(key) ?? []), page]);
    }
    const linkedPage = (sameName: SourcePage[]): SourcePage => sameName.find(p => p.isPublic) ?? sameName[0]!;
    const publicNames = new Set<string>();
    const publicKeys = new Set<string>();
    const flatFilenames: string[] = [];
    for (const [key, sameName] of byName) {
        const first = linkedPage(sameName);
        flatFilenames.push(first.name + '.md');
        if (first.isPublic) {
            publicNames.add(first.name);
            publicKeys.add(key);
        }
    }

    // Auto-generate index page if no public page is the home page and no static file is (Iteration 11B)
    const needsAutoIndex = !publicKeys.has('index') && plan.isFree('index.html');
    if (needsAutoIndex) {
        // The generated page is the page "index": [[index]] leads to it, not to a placeholder
        if (!byName.has('index')) {
            flatFilenames.push('index.md');
        }
        publicNames.add(byName.has('index') ? linkedPage(byName.get('index')!).name : 'index');
        publicKeys.add('index');
    }

    // Build resolver from ALL names (so wikilinks resolve even to non-public pages). The files
    // that are planned at the root already are not given to a page.
    const reserved = plan.paths().filter(p => !p.includes('/') && p.toLowerCase().endsWith('.html')).map(p => p.slice(0, -'.html'.length).toLowerCase());
    const resolver = new FileResolver(flatFilenames, publicNames, reserved);
    // Static pages are found by name too. They have no slug of their own here: their paths are planned above.
    const staticNames = new FileResolver(staticPages.map(p => p.name + '.md'));
    const staticByName = new Map<string, StaticPage>();
    for (const page of staticPages) {
        if (!staticByName.has(page.name.toLowerCase())) {
            staticByName.set(page.name.toLowerCase(), page);
        }
    }

    // Give every public page a file of its own
    for (const sameName of byName.values()) {
        const first = linkedPage(sameName);
        const published = sameName.filter(p => p.isPublic);
        for (const page of published) {
            page.href = page === first ? resolver.resolve(page.name) : resolver.hrefForDuplicate(page.name, page.relativePath);
            plan.add(page.href, page.relativePath, { content: '' });
        }
        if (sameName.length > 1 && published.length > 0) {
            const others = published.filter(p => p !== first).map(p => `"${p.relativePath}" is published as ${p.href}`);
            const hidden = sameName.filter(p => !p.isPublic).map(p => `"${p.relativePath}" is not public and is not published`);
            warn(`Filename collision: ${sameName.map(p => `"${p.relativePath}"`).join(' and ')} share the same name. [[${first.name}]] links to "${first.relativePath}". ${[...others, ...hidden].join('; ')}.`);
        }
    }
    if (needsAutoIndex) {
        plan.add('index.html', 'the generated home page', { content: '' });
    }
    const publicPages = pages.filter(p => p.isPublic);
    const nonPublicCount = pages.length - publicPages.length;

    /** The file a wikilink leads to, as a path under the output root. */
    const targetOf = (pageFileName: string): string => {
        const listed = resolver.find(pageFileName);
        if (listed && publicKeys.has(listed.toLowerCase())) {
            return resolver.resolve(pageFileName);
        }
        const staticName = staticNames.find(pageFileName);
        if (staticName) {
            return staticByName.get(staticName.toLowerCase())!.href;
        }
        // A page that is not public (a dead link), or one nobody wrote (a placeholder)
        return resolver.resolve(pageFileName);
    };
    const resolverFn: WikilinkResolverFn = (pageFileName, env) => {
        const page = env as RenderEnv;
        let target: string;
        if (page.self && page.self.name.toLowerCase() === pageFileName.toLowerCase()) {
            page.self.used = true;
            target = page.self.target;
        } else {
            page.linked?.add(pageFileName);
            target = targetOf(pageFileName);
        }
        // With a base URL the links stay relative to the root here, and withBaseUrl() completes them
        return baseUrl ? target : linkFrom(page.from ?? 'index.html', '')(target);
    };

    // Assets found in pages, by source file: where each goes under the output root
    const assetPaths = new Map<string, string>();
    const assetLog: string[] = [];
    const assetWarnings: string[] = [];
    const missingAssets = new Set<string>();
    /** Plan the copy of an asset, and set the reference to the path it gets. */
    const planAsset = (ref: Omit<AssetRef, 'originalRef'>, written: string): void => {
        const known = assetPaths.get(ref.absSource);
        if (known !== undefined) {
            ref.outputRelPath = known;
            return;
        }
        if (!isReadableFile(ref.absSource)) {
            if (!missingAssets.has(ref.absSource)) {
                missingAssets.add(ref.absSource);
                assetWarnings.push(`Referenced asset not found: ${written}`);
            }
            return;
        }
        // A file of the static directory is planned at this path already, by the same source
        const planned = plan.add(ref.outputRelPath, ref.absSource, { copyFrom: ref.absSource }, 'rename')!;
        ref.outputRelPath = planned;
        assetPaths.set(ref.absSource, planned);
        assetLog.push(`  [asset] ${planned}`);
    };
    let assetsCopied = 0;
    const flushAssetLog = (): void => {
        for (const line of assetLog) console.log(line);
        assetsCopied += assetLog.length;
        assetLog.length = 0;
        for (const w of assetWarnings) {
            console.log(`  [warning] ${w}`);
            warningCount++;
        }
        assetWarnings.length = 0;
    };
    /**
     * The front matter image of a page, as an address without the base URL. With assets on for
     * the page, a file beside the page is copied like the images of its text.
     */
    const imageOf = (image: string | undefined, assetsEnabled: boolean, pageRelPath: string, inputDir: string): string | undefined => {
        if (!image || !isLocalRef(image) || !assetsEnabled) return image;
        const ref = resolveAsset(image, pageRelPath, inputDir);
        planAsset(ref, image);
        return encodePath(ref.outputRelPath) + ref.suffix;
    };
    /** The address of a front matter image for a page: one elsewhere as it is, a file of the site through the page's links. */
    const imageAddress = (image: string | undefined, link: Link): string | undefined => (image && isLocalRef(image) ? link(image) : image);

    for (const page of publicPages) {
        const assetsEnabled = page.fields.assets !== undefined ? page.fields.assets : defaultAssets;
        page.image = imageOf(page.fields.image, assetsEnabled, page.relativePath, input);
    }

    // Build navigation from public pages with metadata (Iteration 3)
    const navPages: PageEntry[] = publicPages
        .map(p => ({
            name: p.name,
            href: p.href,
            title: p.fields.title,
            order: p.fields.order,
            date: p.fields.date,
            description: p.fields.description,
            author: p.fields.author,
            image: p.image,
            excerpt: extractExcerpt(frontMatterService.stripFrontMatter(p.content)),
        }));

    // Sort nav: ordered pages first (by order value), then unordered alphabetically (Iteration 3B)
    navPages.sort((a, b) => {
        // index always first
        if (a.href === 'index.html') return -1;
        if (b.href === 'index.html') return 1;

        const aHasOrder = a.order !== undefined;
        const bHasOrder = b.order !== undefined;

        if (aHasOrder && bHasOrder) return a.order! - b.order!;
        if (aHasOrder && !bHasOrder) return -1;
        if (!aHasOrder && bHasOrder) return 1;

        // Both unordered: alphabetical by display name
        const aName = a.title || a.name;
        const bName = b.title || b.name;
        return aName.localeCompare(bName) || (a.href < b.href ? -1 : 1);
    });

    if (needsAutoIndex) {
        navPages.unshift({ name: 'index', href: 'index.html', title: 'Home' });
    }

    // Set up markdown-it with plugins
    const wikilinkService = new WikilinkService();

    // Markdown-it instance for nav rendering (wikilink-aware page names)
    const navMd = new MarkdownIt({ html: true });
    wikilinkPlugin(navMd, {
        wikilinkService,
        resolver: resolverFn,
    });

    // Custom navigation from nav.md (Iteration 12J). Rendered once for each folder that holds
    // pages: without a base URL its links are relative to the page that shows it.
    const navContent = navFile ? frontMatterService.stripFrontMatter(fs.readFileSync(path.join(input, navFile.relativePath), 'utf-8')) : undefined;
    const customNavs = new Map<string, string>();
    const navFor = (from: string, currentHref?: string): string => {
        if (navContent === undefined) {
            return buildNav(navPages, currentHref, from, baseUrl, navMd);
        }
        const folder = baseUrl ? '' : path.posix.dirname(from);
        if (!customNavs.has(folder)) {
            const env: RenderEnv = { from };
            const navHtml = withBaseUrl(navMd.render(navContent, env), baseUrl);
            customNavs.set(folder, `    <nav class="site-nav">\n${navHtml}    </nav>`);
        }
        return customNavs.get(folder)!;
    };
    if (navFile) {
        console.log(`  [nav] Using custom navigation from ${navFile.relativePath}`);
    }

    /** A markdown-it instance for one page, with every plugin. */
    const markdownFor = (pageDir: string, pageRetina: boolean): Markdown => {
        const pageMd = new MarkdownIt({ html: true });
        wikilinkPlugin(pageMd, {
            wikilinkService,
            resolver: resolverFn,
        });
        pageMd.use(taskTagPlugin);
        pageMd.use(mermaidPlugin);
        pageMd.use(mathPlugin);
        pageMd.use(imageSizePlugin);
        addHeadingIds(pageMd);
        retinaPlugin(pageMd, { retina: pageRetina, pageDir });
        return pageMd;
    };

    /** Warn about each page a rendered page links to that is not public. */
    const warnOfDeadLinks = (pageName: string, linked: Set<string>): void => {
        const dead = new Set<string>();
        for (const name of linked) {
            const listed = resolver.find(name);
            if (listed && !publicKeys.has(listed.toLowerCase()) && !staticNames.find(name)) {
                dead.add(listed);
            }
        }
        for (const npPage of dead) {
            warn(`${pageName} links to non-public page "${npPage}" (dead link)`);
        }
    };

    // Convert only public pages
    for (const page of publicPages) {
        converting(page.relativePath, () => {
            const meta = page;
            const pageName = page.name;
            const link = linkFrom(page.href, baseUrl);

            // Retina: the page's own setting, or the global one (Iteration 5)
            const pageRetina = meta.fields.retina !== undefined ? meta.fields.retina : retina;

            // Apply retina plugin per-page
            const pageDir = path.dirname(path.join(input, page.relativePath));
            const pageMd = markdownFor(pageDir, pageRetina);

            // Strip front matter before rendering
            const strippedMarkdown = frontMatterService.stripFrontMatter(meta.content);
            const env: RenderEnv = { from: page.href, linked: new Set() };
            let htmlBody = pageMd.render(strippedMarkdown, env);

            // Asset discovery, path rewriting, and copying (Iteration 2, 12J)
            const assetsEnabled = meta.fields.assets !== undefined ? meta.fields.assets : defaultAssets;
            if (assetsEnabled) {
                const refs = discoverAssetRefs(htmlBody, page.relativePath, input);
                for (const ref of refs) planAsset(ref, unescapeHtml(ref.originalRef));
                htmlBody = rewriteAssetPaths(htmlBody, refs, link);
            }

            // Prepend baseUrl to wikilink hrefs in article body (Iteration 12O)
            htmlBody = withBaseUrl(htmlBody, baseUrl);

            // Check for links to non-public pages and log warnings
            warnOfDeadLinks(pageName, env.linked!);

            // Title from front matter or filename (Iteration 3A, 12F: strip brackets)
            const isHome = page.href === 'index.html';
            const title = meta.fields.title
                ? stripBrackets(meta.fields.title)
                : (isHome ? 'Home' : stripBrackets(pageName));

            // Per-page layout override (Iteration 4C)
            const pageLayout = meta.fields.layout || layout;

            // Generate TOC (Iteration 6D)
            const toc = generateToc(htmlBody);

            // Detect mermaid/math content for script/CSS injection
            const hasMermaid = htmlBody.includes('<pre class="mermaid">');
            const hasMath = htmlBody.includes('class="katex"');

            // Per-page stylesheets: add KaTeX CSS if math is present
            const pageStylesheets = hasMath
                ? [...stylesheetsFor(link), 'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css']
                : stylesheetsFor(link);

            const nav = navFor(page.href, page.href);
            let html = wrapHtml(title, nav, htmlBody, {
                stylesheets: pageStylesheets,
                description: meta.fields.description,
                date: meta.fields.date,
                author: meta.fields.author,
                image: imageAddress(page.image, link),
                toc,
                layout: pageLayout,
                layoutsDir: resolvedLayoutsDir,
                includesDir: resolvedIncludesDir,
                baseUrl,
                homeLink: pageLayout === 'blog' && !isHome,
                heading: pageLayout === 'blog' && !isHome,
                siteTitle,
            });

            // Inject mermaid script before </body> if page has mermaid diagrams
            if (hasMermaid) {
                html = withMermaidScript(html, theme);
            }

            plan.add(page.href, page.relativePath, { content: html });
            console.log(`  ${pageName}.md -> ${page.href}`);
        });
    }

    // Copy discovered assets (Iteration 2, 12J: resolved paths)
    flushAssetLog();

    // Process static directory: convert markdown to HTML, copy other files verbatim
    const staticPageEntries: PageEntry[] = [];
    for (const page of staticPages) {
        const source = `${staticDir}/${page.relativePath}`;
        converting(source, () => {
            // Convert markdown to HTML with full plugin pipeline
            const fields = page.fields;
            const strippedMarkdown = frontMatterService.stripFrontMatter(page.content);
            const pageName = page.name;
            const pageLayout = fields.layout || layout;
            const link = linkFrom(page.href, baseUrl);

            // Set up markdown-it for this static page
            const pageDir = path.dirname(path.join(staticDirAbsolute, page.relativePath));
            const staticMd = markdownFor(pageDir, fields.retina !== undefined ? fields.retina : retina);

            const env: RenderEnv = { from: page.href, linked: new Set() };
            let htmlBody = staticMd.render(strippedMarkdown, env);

            // Asset discovery for static markdown pages
            const assetsEnabled = fields.assets !== undefined ? fields.assets : defaultAssets;
            if (assetsEnabled) {
                const refs = discoverAssetRefs(htmlBody, page.relativePath, staticDirAbsolute);
                for (const ref of refs) planAsset(ref, unescapeHtml(ref.originalRef));
                htmlBody = rewriteAssetPaths(htmlBody, refs, link);
            }

            // Prepend baseUrl to wikilink hrefs
            htmlBody = withBaseUrl(htmlBody, baseUrl);
            warnOfDeadLinks(source, env.linked!);

            const title = fields.title ? stripBrackets(fields.title) : stripBrackets(pageName);
            const toc = generateToc(htmlBody);

            const hasMermaid = htmlBody.includes('<pre class="mermaid">');
            const hasMath = htmlBody.includes('class="katex"');
            const pageStylesheets = hasMath
                ? [...stylesheetsFor(link), 'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css']
                : stylesheetsFor(link);

            const nav = navFor(page.href);
            let html = wrapHtml(title, nav, htmlBody, {
                stylesheets: pageStylesheets,
                description: fields.description,
                date: fields.date,
                author: fields.author,
                image: imageAddress(imageOf(fields.image, assetsEnabled, page.relativePath, staticDirAbsolute), link),
                toc,
                layout: pageLayout,
                layoutsDir: resolvedLayoutsDir,
                includesDir: resolvedIncludesDir,
                baseUrl,
                siteTitle,
            });

            if (hasMermaid) {
                html = withMermaidScript(html, theme);
            }

            plan.add(page.href, source, { content: html });
            console.log(`  [static] ${page.relativePath} -> ${page.href}`);
            flushAssetLog();

            // Track for sitemap
            staticPageEntries.push({
                name: pageName,
                href: page.href,
                title: fields.title || pageName,
                date: fields.date,
                description: fields.description,
            });
        });
    }
    // Non-markdown files: copied verbatim preserving directory structure
    for (const relativePath of staticCopies) {
        console.log(`  [static] ${relativePath}`);
    }

    // Auto-generate index.html if no index.md was found (Iteration 11B)
    // Generate as direct HTML to handle page names with brackets cleanly (Iteration 12F)
    if (needsAutoIndex) {
        const useBlogIndex = blogIndex || layout === 'blog';
        const link = linkFrom('index.html', baseUrl);
        let indexBody: string;

        if (useBlogIndex) {
            // Blog-aware index: recent cards, year list, archives
            indexBody = generateBlogIndexBody(navPages, baseUrl, recentCount);
        } else {
            // Standard flat index
            const indexItems = navPages
                .filter(p => p.href !== 'index.html')
                .map(p => `<li>${renderPageName(navMd, p.title || p.name, p.href, 'index.html', baseUrl)}</li>`);
            indexBody = `<h1 id="home">Home</h1>\n<ul>\n${indexItems.join('\n')}\n</ul>`;
        }

        const indexToc = generateToc(indexBody);
        const titleText = siteTitle || 'Home';

        const nav = navFor('index.html', 'index.html');
        const indexHtml = wrapHtml(titleText, nav, indexBody, {
            stylesheets: stylesheetsFor(link),
            toc: indexToc,
            layout,
            layoutsDir: resolvedLayoutsDir,
            includesDir: resolvedIncludesDir,
            baseUrl,
            siteTitle,
        });
        plan.add('index.html', 'the generated home page', { content: indexHtml });
        console.log(`  [info] No index.md found - generating ${useBlogIndex ? 'blog' : 'page'} index`);
    }

    // Generate placeholder pages for missing wikilink targets. A link to a page that is not
    // public is a dead link, and gets no placeholder: the resolver does not count it as missing.
    const missingTargets = resolver.getMissingTargets();
    for (const pageName of missingTargets) {
        const href = resolver.resolve(pageName);
        const nav = navFor(href);
        const body = `    <h1>${escapeHtml(stripBrackets(pageName))}</h1>\n    <p class="missing-page">This page has not been created yet.</p>`;
        const html = wrapHtml(stripBrackets(pageName), nav, body, { stylesheets: stylesheetsFor(linkFrom(href, baseUrl)), layout, layoutsDir: resolvedLayoutsDir, includesDir: resolvedIncludesDir, baseUrl });

        plan.add(href, `the placeholder for [[${pageName}]]`, { content: html });
        console.log(`  [missing] ${href} (placeholder)`);
    }

    // Generate sitemap.xml (Iteration 6B) — includes static pages
    const sitemapPages = [...navPages, ...staticPageEntries];
    const sitemapXml = generateSitemap(sitemapPages, baseUrl);
    if (plan.add('sitemap.xml', 'the sitemap', { content: sitemapXml }, 'skip') === null) {
        warn('The static directory has a file sitemap.xml, which is published in place of the generated sitemap.');
    } else {
        console.log('  [sitemap] sitemap.xml');
    }

    // Generate RSS feed (Iteration 6C)
    const rssFeed = generateRssFeed(navPages, baseUrl, siteTitle || 'AS Notes Site');
    if (plan.add('feed.xml', 'the feed', { content: rssFeed }, 'skip') === null) {
        warn('The static directory has a file feed.xml, which is published in place of the generated feed.');
    } else {
        console.log('  [rss] feed.xml');
    }

    // Everything is checked and rendered: replace the output folder
    replacingOutput = true;
    plan.commit(output);
    replacingOutput = false;

    const totalFiles = publicPages.length;
    const placeholders = missingTargets.size;
    console.log(`\nConverted ${totalFiles} page(s), generated ${placeholders} placeholder(s) -> ${output}`);
    if (assetsCopied > 0) {
        console.log(`Copied ${assetsCopied} asset(s)`);
    }
    if (nonPublicCount > 0) {
        console.log(`Skipped ${nonPublicCount} non-public page(s)`);
    }
    if (warningCount > 0) {
        console.log(`${warningCount} warning(s)`);
    }
}

/**
 * Run the publisher for a command line. A run that cannot go on says why in plain words and
 * ends with exit code 1. A fault of the publisher itself is also told in plain words, with the
 * page it happened on, and then with the detail a bug report needs.
 */
function main(): void {
    try {
        publish(parseArgs(process.argv));
    } catch (err) {
        if (err instanceof HelpRequested) {
            console.log(err.message);
            return;
        }
        if (err instanceof PublishError) {
            console.error(err.message);
            process.exit(1);
        }
        const fault = err as Error;
        console.error(`asnotes-publish stopped: ${fault.message}`);
        console.error(replacingOutput
            ? 'It stopped while writing the site, so the output folder is incomplete. Run the publish again.'
            : 'Nothing was written: the output folder is as it was.');
        console.error('\nDetails, for a bug report:');
        console.error(fault.cause instanceof Error ? fault.cause.stack : fault.stack);
        process.exit(1);
    }
}

function getBuiltInThemeCss(name: string): string | null {
    switch (name) {
        case 'default':
            return `/* AS Notes default theme */

*,
*::before,
*::after {
    box-sizing: border-box;
}

html,
body {
    margin: 0;
    padding: 0;
}

/* -- Layout grid -------------------------------------------------- */

body {
    display: grid;
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr auto;
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
    line-height: 1.6;
    color: #24292e;
    background: #ffffff;
}

/* -- Header / footer ---------------------------------------------- */

header {
    grid-column: 1 / -1;
    grid-row: 1;
}

footer {
    grid-column: 1 / -1;
    grid-row: 3;
}

.site-header {
    display: flex;
    align-items: center;
    padding: 0.75rem 1.5rem;
    background: #f6f8fa;
    border-bottom: 1px solid #d0d7de;
}

.site-header .site-title {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 600;
    font-size: 1rem;
    color: #24292e;
    text-decoration: none;
}

.site-header .site-title:hover {
    color: #0366d6;
}

.site-header .site-logo {
    flex-shrink: 0;
}

.site-footer {
    padding: 1rem 1.5rem;
    border-top: 1px solid #d0d7de;
    background: #f6f8fa;
    font-size: 0.85rem;
    color: #586069;
    text-align: center;
}

.site-footer a {
    color: #0366d6;
}

/* -- Nav toggle --------------------------------------------------- */

.nav-toggle {
    position: fixed;
    top: 0.6rem;
    right: 1.5rem;
    z-index: 1001;
    background: none;
    border: 1px solid #d0d7de;
    color: #24292e;
    font-size: 1.25rem;
    cursor: pointer;
    padding: 0.25rem 0.5rem;
    border-radius: 6px;
    line-height: 1;
}

.nav-toggle:hover {
    background: #eaeef2;
}

/* -- Nav backdrop ------------------------------------------------- */

.nav-backdrop {
    display: none;
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.3);
    z-index: 999;
}

body.nav-open .nav-backdrop {
    display: block;
}

/* -- Flyout sidebar nav ------------------------------------------- */

.site-nav {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: 260px;
    background: #f6f8fa;
    border-right: 1px solid #d0d7de;
    padding: 1.5rem 1rem;
    transform: translateX(-100%);
    transition: transform 0.25s ease;
    z-index: 1000;
    overflow-y: auto;
}

body.nav-open .site-nav {
    transform: translateX(0);
}

.site-nav ul {
    list-style: none;
    margin: 0;
    padding: 0;
}

.site-nav ul li {
    margin: 0.2rem 0;
    padding: 0.3rem 0.6rem;
    border-radius: 6px;
    font-size: 0.875rem;
    line-height: 1.4;
    cursor: pointer;
}

.site-nav ul li a {
    text-decoration: none;
    color: #24292f;
}

.site-nav ul li a:hover {
    text-decoration: underline;
}

.site-nav ul li:hover {
    background: #eaeef2;
}

.site-nav ul li:hover a {
    color: #0550ae;
}

.site-nav ul li.nav-current {
    background: #ddf4ff;
    font-weight: 600;
}

.site-nav ul li.nav-current a {
    color: #0550ae;
}

/* -- Content ------------------------------------------------------ */

article {
    grid-column: 1;
    grid-row: 2;
    padding: 2rem 3rem;
    max-width: 900px;
    overflow-x: auto;
}

article.markdown-body {
    grid-column: 1;
    grid-row: 2;
    padding: 2rem 3rem;
    max-width: 900px;
    overflow-x: auto;
}

article.blog-post {
    grid-column: 1;
    grid-row: 2;
    padding: 2rem 3rem;
    max-width: 1000px;
    margin: 0 auto;
}

/* -- Typography --------------------------------------------------- */

h1, h2, h3, h4 {
    margin-top: 24px;
    margin-bottom: 16px;
    font-weight: 600;
}

a {
    color: #0366d6;
    text-decoration: none;
}

a:hover {
    text-decoration: underline;
}

/* -- Code --------------------------------------------------------- */

code {
    background: #f6f8fa;
    padding: 2px 6px;
    border-radius: 3px;
    font-size: 85%;
}

pre {
    background: #f6f8fa;
    padding: 16px;
    border-radius: 6px;
    overflow-x: auto;
}

pre code {
    background: none;
    padding: 0;
}

/* -- Images ------------------------------------------------------- */

img {
    max-width: 100%;
    height: auto;
}

/* -- Table of contents -------------------------------------------- */

.toc {
    background: #f6f8fa;
    border: 1px solid #e1e4e8;
    border-radius: 6px;
    padding: 12px 20px;
    margin-bottom: 24px;
}

.toc summary {
    font-weight: 600;
    cursor: pointer;
}

.toc ul {
    margin: 8px 0 0 0;
}

.toc li {
    margin: 4px 0;
}

/* -- Blog date ---------------------------------------------------- */

.page-date {
    display: block;
    color: #586069;
    font-size: 0.9em;
    margin-bottom: 16px;
}

/* -- Missing page ------------------------------------------------- */

.missing-page {
    color: #cb2431;
    font-style: italic;
}

/* -- Mermaid diagrams --------------------------------------------- */

pre.mermaid {
    background: none;
    border: none;
    text-align: center;
    padding: 16px 0;
}

/* -- Blog layout (single column, nav below content) --------------- */

body[data-layout="blog"] {
    display: block;
}

body[data-layout="blog"] article.blog-post {
    max-width: 1000px;
    margin: 0 auto;
    padding: 2rem 3rem;
}

body[data-layout="blog"] .nav-toggle,
body[data-layout="blog"] .nav-backdrop {
    display: none;
}

body[data-layout="blog"] .site-nav {
    position: static;
    width: auto;
    transform: none;
    transition: none;
    border-right: none;
    padding: 1.5rem;
    max-width: 1000px;
    margin: 0 auto;
}

body[data-layout="blog"] .site-nav ul {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
}

/* -- Desktop: static sidebar -------------------------------------- */

@media (min-width: 701px) {
    body {
        grid-template-columns: 260px 1fr;
    }

    .nav-toggle,
    .nav-backdrop {
        display: none;
    }

    .site-nav {
        position: static;
        transform: none;
        transition: none;
        z-index: auto;
        grid-column: 1;
        grid-row: 2;
    }

    article,
    article.markdown-body {
        grid-column: 2;
    }

    article.blog-post {
        grid-column: 2;
    }
}

/* -- Mobile ------------------------------------------------------- */

@media (max-width: 700px) {
    article,
    article.markdown-body,
    article.blog-post {
        padding: 1.5rem;
    }
}

.blog-home-link {
    margin-bottom: 1rem;
}

.blog-home-link a {
    text-decoration: none;
    opacity: 0.7;
}

.blog-home-link a:hover {
    opacity: 1;
}
`;
        case 'dark':
            return `/* AS Notes dark theme */

*,
*::before,
*::after {
    box-sizing: border-box;
}

html,
body {
    margin: 0;
    padding: 0;
}

/* -- Layout grid -------------------------------------------------- */

body {
    display: grid;
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr auto;
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
    line-height: 1.6;
    color: #c9d1d9;
    background: #0d1117;
}

/* -- Header / footer ---------------------------------------------- */

header {
    grid-column: 1 / -1;
    grid-row: 1;
}

footer {
    grid-column: 1 / -1;
    grid-row: 3;
}

.site-header {
    display: flex;
    align-items: center;
    padding: 0.75rem 1.5rem;
    background: #161b22;
    border-bottom: 1px solid #30363d;
}

.site-header .site-title {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 600;
    font-size: 1rem;
    color: #c9d1d9;
    text-decoration: none;
}

.site-header .site-title:hover {
    color: #58a6ff;
}

.site-header .site-logo {
    flex-shrink: 0;
}

.site-footer {
    padding: 1rem 1.5rem;
    border-top: 1px solid #30363d;
    background: #161b22;
    font-size: 0.85rem;
    color: #8b949e;
    text-align: center;
}

.site-footer a {
    color: #58a6ff;
}

/* -- Nav toggle --------------------------------------------------- */

.nav-toggle {
    position: fixed;
    top: 0.6rem;
    right: 1.5rem;
    z-index: 1001;
    background: none;
    border: 1px solid #30363d;
    color: #c9d1d9;
    font-size: 1.25rem;
    cursor: pointer;
    padding: 0.25rem 0.5rem;
    border-radius: 6px;
    line-height: 1;
}

.nav-toggle:hover {
    background: #1f2937;
}

/* -- Nav backdrop ------------------------------------------------- */

.nav-backdrop {
    display: none;
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    z-index: 999;
}

body.nav-open .nav-backdrop {
    display: block;
}

/* -- Flyout sidebar nav ------------------------------------------- */

.site-nav {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: 260px;
    background: #161b22;
    border-right: 1px solid #30363d;
    padding: 1.5rem 1rem;
    transform: translateX(-100%);
    transition: transform 0.25s ease;
    z-index: 1000;
    overflow-y: auto;
}

body.nav-open .site-nav {
    transform: translateX(0);
}

.site-nav ul {
    list-style: none;
    margin: 0;
    padding: 0;
}

.site-nav ul li {
    margin: 0.2rem 0;
    padding: 0.3rem 0.6rem;
    border-radius: 6px;
    font-size: 0.875rem;
    line-height: 1.4;
    cursor: pointer;
}

.site-nav ul li a {
    text-decoration: none;
    color: #c9d1d9;
}

.site-nav ul li a:hover {
    text-decoration: underline;
}

.site-nav ul li:hover {
    background: #1f2937;
}

.site-nav ul li:hover a {
    color: #58a6ff;
}

.site-nav ul li.nav-current {
    background: #1f2937;
    font-weight: 600;
}

.site-nav ul li.nav-current a {
    color: #58a6ff;
}

/* -- Content ------------------------------------------------------ */

article {
    grid-column: 1;
    grid-row: 2;
    padding: 2rem 3rem;
    max-width: 900px;
    overflow-x: auto;
}

article.markdown-body {
    grid-column: 1;
    grid-row: 2;
    padding: 2rem 3rem;
    max-width: 900px;
    overflow-x: auto;
}

article.blog-post {
    grid-column: 1;
    grid-row: 2;
    padding: 2rem 3rem;
    max-width: 1000px;
    margin: 0 auto;
}

/* -- Typography --------------------------------------------------- */

h1, h2, h3, h4 {
    margin-top: 24px;
    margin-bottom: 16px;
    font-weight: 600;
    color: #f0f6fc;
}

a {
    color: #58a6ff;
    text-decoration: none;
}

a:hover {
    text-decoration: underline;
}

/* -- Code --------------------------------------------------------- */

code {
    background: #161b22;
    padding: 2px 6px;
    border-radius: 3px;
    font-size: 85%;
}

pre {
    background: #161b22;
    padding: 16px;
    border-radius: 6px;
    overflow-x: auto;
}

pre code {
    background: none;
    padding: 0;
}

/* -- Images ------------------------------------------------------- */

img {
    max-width: 100%;
    height: auto;
}

/* -- Table of contents -------------------------------------------- */

.toc {
    background: #161b22;
    border: 1px solid #30363d;
    border-radius: 6px;
    padding: 12px 20px;
    margin-bottom: 24px;
}

.toc summary {
    font-weight: 600;
    cursor: pointer;
    color: #f0f6fc;
}

.toc ul {
    margin: 8px 0 0 0;
}

.toc li {
    margin: 4px 0;
}

/* -- Blog date ---------------------------------------------------- */

.page-date {
    display: block;
    color: #8b949e;
    font-size: 0.9em;
    margin-bottom: 16px;
}

/* -- Missing page ------------------------------------------------- */

.missing-page {
    color: #f85149;
    font-style: italic;
}

/* -- Mermaid diagrams --------------------------------------------- */

pre.mermaid {
    background: none;
    border: none;
    text-align: center;
    padding: 16px 0;
}

/* -- Blog layout (single column, nav below content) --------------- */

body[data-layout="blog"] {
    display: block;
}

body[data-layout="blog"] article.blog-post {
    max-width: 1000px;
    margin: 0 auto;
    padding: 2rem 3rem;
}

body[data-layout="blog"] .nav-toggle,
body[data-layout="blog"] .nav-backdrop {
    display: none;
}

body[data-layout="blog"] .site-nav {
    position: static;
    width: auto;
    transform: none;
    transition: none;
    border-right: none;
    padding: 1.5rem;
    max-width: 1000px;
    margin: 0 auto;
}

body[data-layout="blog"] .site-nav ul {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
}

/* -- Desktop: static sidebar -------------------------------------- */

@media (min-width: 701px) {
    body {
        grid-template-columns: 260px 1fr;
    }

    .nav-toggle,
    .nav-backdrop {
        display: none;
    }

    .site-nav {
        position: static;
        transform: none;
        transition: none;
        z-index: auto;
        grid-column: 1;
        grid-row: 2;
    }

    article,
    article.markdown-body {
        grid-column: 2;
    }

    article.blog-post {
        grid-column: 2;
    }
}

/* -- Mobile ------------------------------------------------------- */

@media (max-width: 700px) {
    article,
    article.markdown-body,
    article.blog-post {
        padding: 1.5rem;
    }
}

.blog-home-link {
    margin-bottom: 1rem;
}

.blog-home-link a {
    text-decoration: none;
    opacity: 0.7;
}

.blog-home-link a:hover {
    opacity: 1;
}
`;
        default:
            return null;
    }
}

main();
