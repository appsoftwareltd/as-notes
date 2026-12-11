import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { discard, png, publishSite, runCli, writeTree, type PublishedSite } from './publishSite.js';

/**
 * Whole sites, published as a person publishes them: what is written where, and where each
 * link leads.
 */
let site: PublishedSite | undefined;
afterEach(() => {
    if (site) discard(site);
    site = undefined;
});
const htmlFiles = (s: PublishedSite) => [...s.files.keys()].filter((name) => name.endsWith('.html')).sort();
const holding = (s: PublishedSite, text: string) => [...s.files].filter(([, content]) => content.includes(text)).map(([name]) => name).sort();

describe('static pages', () => {
    it('publishes a static page in a subfolder with links, styles and images that lead from its own folder', () => {
        site = publishSite({
            'A.md': 'See [[Privacy]] and [[Contact]].\n',
            'static/legal/Privacy.md': 'Back to [[A]] and [[Contact]] ![p](img/p.png)\n\n## Part\n',
            'static/legal/img/p.png': png(4, 4),
            'static/Contact.md': 'Write to us. See [[Privacy]].\n',
        }, ['--default-public', '--default-assets', '--theme', 'default']);
        expect(site.status).toBe(0);
        // The page that links to it finds it where it is
        expect(site.files.get('a.html')).toContain('<a href="legal/privacy.html" class="wikilink">Privacy</a>');
        expect(site.files.get('contact.html')).toContain('<a href="legal/privacy.html" class="wikilink">Privacy</a>');
        const page = site.files.get('legal/privacy.html')!;
        // Its own links climb out of its folder
        expect(page).toContain('<a href="../a.html" class="wikilink">A</a>');
        expect(page).toContain('<a href="../contact.html" class="wikilink">Contact</a>');
        expect(page).toContain('<link rel="stylesheet" href="../theme-default.css">');
        expect(page).toContain('<link rel="stylesheet" href="../retina.css">');
        expect(page).toContain('<li><a href="../a.html">A</a></li>');
        expect(page).toContain('src="img/p.png"');
        expect(page).toContain('<a href="#part">Part</a>');
        // The image is published once, where the static directory has it
        expect([...site.files.keys()].filter((name) => name.endsWith('.png'))).toEqual(['legal/img/p.png']);
        expect(site.stdout).toContain('generated 0 placeholder(s)');
    });

    it('gives the same page addresses from the site root with a base URL', () => {
        site = publishSite({
            'A.md': 'See [[Privacy]].\n',
            'static/legal/Privacy.md': 'Back to [[A]] ![p](img/p.png)\n',
            'static/legal/img/p.png': png(4, 4),
            'nav.md': '- [[A]]\n- [[Privacy]]\n',
        }, ['--default-public', '--default-assets', '--theme', 'default', '--base-url', '/base']);
        expect(site.status).toBe(0);
        expect(site.files.get('a.html')).toContain('href="/base/legal/privacy.html"');
        const page = site.files.get('legal/privacy.html')!;
        expect(page).toContain('<a href="/base/a.html" class="wikilink">A</a>');
        expect(page).toContain('href="/base/theme-default.css"');
        expect(page).toContain('src="/base/legal/img/p.png"');
        expect(page).toContain('<li><a href="/base/legal/privacy.html" class="wikilink">Privacy</a></li>');
    });

    it('renders nav.md for a page in a subfolder with links that lead from that folder', () => {
        site = publishSite({
            'A.md': 'Text.\n',
            'static/legal/Privacy.md': 'Text.\n',
            'nav.md': '- [[A]]\n- [[Privacy]]\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(site.files.get('a.html')).toContain('<li><a href="legal/privacy.html" class="wikilink">Privacy</a></li>');
        expect(site.files.get('legal/privacy.html')).toContain('<li><a href="../a.html" class="wikilink">A</a></li>');
        expect(site.files.get('legal/privacy.html')).toContain('<li><a href="privacy.html" class="wikilink">Privacy</a></li>');
    });

    it('publishes a static page and a page of the same name to files of their own', () => {
        site = publishSite({
            'About.md': 'NORMAL-ABOUT\n',
            'Other.md': 'Link to [[About]].\n',
            'static/About.md': 'STATIC-ABOUT\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        // The static page has the address its path gives it; the note gets another
        expect(holding(site, 'STATIC-ABOUT')).toEqual(['about.html']);
        const [normal] = holding(site, 'NORMAL-ABOUT');
        expect(normal).toMatch(/^about-[0-9a-f]{8}\.html$/);
        // A link by name, and the nav, lead to the note
        expect(site.files.get('other.html')).toContain(`<a href="${normal}" class="wikilink">About</a>`);
        expect(site.files.get('other.html')).toContain(`<li><a href="${normal}">About</a></li>`);
    });

    it('takes a static index page as the home page, and writes no generated one over it', () => {
        site = publishSite({ 'A.md': 'Back to [[index]].\n', 'static/index.md': 'STATIC-HOME\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(holding(site, 'STATIC-HOME')).toEqual(['index.html']);
        expect(site.files.get('a.html')).toContain('<a href="index.html" class="wikilink">index</a>');
        expect(site.stdout).not.toContain('No index.md found');
        expect(htmlFiles(site)).toEqual(['a.html', 'index.html']);
    });

    it('publishes a note named index beside a static index page, each in its own file', () => {
        site = publishSite({ 'index.md': 'NOTE-HOME\n', 'A.md': 'x\n', 'static/index.md': 'STATIC-HOME\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(holding(site, 'STATIC-HOME')).toEqual(['index.html']);
        expect(holding(site, 'NOTE-HOME')).toHaveLength(1);
        expect(holding(site, 'NOTE-HOME')[0]).toMatch(/^index-[0-9a-f]{8}\.html$/);
    });

    it('gives two static files that would have one path a path each, and says so', () => {
        site = publishSite({ 'A.md': 'x\n', 'static/C.md': 'STATIC-ONE\n', 'static/C++.md': 'STATIC-TWO\n', 'static/c.html': 'STATIC-RAW' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(holding(site, 'STATIC-RAW')).toEqual(['c.html']);
        for (const text of ['STATIC-ONE', 'STATIC-TWO']) {
            expect(holding(site, text)).toHaveLength(1);
            expect(holding(site, text)[0]).toMatch(/^c-[0-9a-f]{8}\.html$/);
        }
        expect(site.stderr).toContain('another file of the static directory has the path c.html');
    });

    it('publishes the files of the static directory in place of generated files of the same name', () => {
        site = publishSite({ 'A.md': 'x\n', 'static/sitemap.xml': 'OWN-SITEMAP', 'static/retina.css': 'OWN-STYLES', 'static/.well-known/security.txt': 'OWN-SECURITY' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(site.files.get('sitemap.xml')).toBe('OWN-SITEMAP');
        expect(site.files.get('retina.css')).toBe('OWN-STYLES');
        expect(site.files.get('.well-known/security.txt')).toBe('OWN-SECURITY');
        expect(site.stderr).toContain('sitemap.xml, which is published in place of the generated sitemap');
    });

    it('treats the static folder as notes when static pages are turned off', () => {
        const notes = { 'A.md': '---\npublic: true\n---\nx\n', 'static/S.md': 'STATIC-TEXT\n' };
        site = publishSite(notes, ['--static-dir', '']);
        expect(site.status).toBe(0);
        expect(holding(site, 'STATIC-TEXT')).toEqual([]);
        discard(site);
        // And in the config file
        site = publishSite(notes);
        fs.writeFileSync(path.join(site.dir, 'config.json'), JSON.stringify({ inputDir: './notes', outputDir: './site2', staticDir: '' }));
        expect(runCli(['--config', path.join(site.dir, 'config.json')]).status).toBe(0);
        expect(fs.existsSync(path.join(site.dir, 'site2', 'a.html'))).toBe(true);
        expect(fs.existsSync(path.join(site.dir, 'site2', 's.html'))).toBe(false);
        // With the default, the static page is published
        expect(holding(site, 'STATIC-TEXT')).toEqual(['s.html']);
    });
});

describe('the home page', () => {
    it('leads [[index]] to the generated home page, and writes no placeholder over it', () => {
        site = publishSite({ 'A.md': 'Back to [[index]] and [[Index]].\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(site.files.get('a.html')).toContain('<a href="index.html" class="wikilink">index</a>');
        expect(site.files.get('index.html')).toContain('<h1 id="home">Home</h1>');
        expect(site.files.get('index.html')).not.toContain('This page has not been created yet');
        expect(site.stdout).toContain('generated 0 placeholder(s)');
        expect(site.stderr).not.toContain('dead link');
    });

    it('leads [[index]] to the generated home page when the note named index is private', () => {
        site = publishSite({ 'A.md': '---\npublic: true\n---\nBack to [[index]].\n', 'index.md': 'PRIVATE-HOME\n' });
        expect(site.status).toBe(0);
        expect(holding(site, 'PRIVATE-HOME')).toEqual([]);
        expect(site.files.get('index.html')).toContain('<h1 id="home">Home</h1>');
        expect(site.stderr).not.toContain('dead link');
    });

    it('treats Index.md as the home page in every way', () => {
        site = publishSite({ 'Index.md': 'HOME-TEXT\n', 'Zebra.md': 'x\n', 'Apple.md': 'x\n' }, ['--default-public', '--layout', 'blog']);
        expect(site.status).toBe(0);
        const home = site.files.get('index.html')!;
        expect(home).toContain('HOME-TEXT');
        expect(home).toContain('<title>Home</title>');
        // No link from the home page to itself, and no heading made from its name
        expect(home).not.toContain('blog-home-link');
        expect(home).not.toContain('post-title');
        expect(site.files.get('apple.html')).toContain('blog-home-link');
        discard(site);

        site = publishSite({ 'Index.md': 'HOME-TEXT\n', 'Zebra.md': 'x\n', 'Apple.md': 'x\n' }, ['--default-public']);
        const nav = /<nav class="site-nav">[\s\S]*?<\/nav>/.exec(site.files.get('apple.html')!)![0];
        expect([...nav.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(([, href, text]) => `${text}=${href}`)).toEqual(['Home=index.html', 'Apple=apple.html', 'Zebra=zebra.html']);
    });
});

describe('links by name', () => {
    it('does not lead a link to a page whose name only has the same slug', () => {
        site = publishSite({ 'C.md': 'C-TEXT\n', 'A.md': '[[C#]] and [[C++]] and [[c]]\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        const page = site.files.get('a.html')!;
        const href = (text: string) => new RegExp(`<a href="([^"]*)" class="wikilink">${text.replace(/[+#]/g, '\\$&')}</a>`).exec(page)![1]!;
        expect(href('c')).toBe('c.html');
        expect(href('C#')).toMatch(/^c-[0-9a-f]{8}\.html$/);
        expect(href('C++')).toMatch(/^c-[0-9a-f]{8}\.html$/);
        expect(href('C#')).not.toBe(href('C++'));
        // Each missing page has its placeholder
        expect(site.files.get(href('C#'))).toContain('This page has not been created yet');
        expect(site.stdout).toContain('generated 2 placeholder(s)');
    });

    it('still leads a link written with underscores to the page written with hyphens', () => {
        site = publishSite({ '2026-03-01.md': 'x\n', 'A.md': '[[2026_03_01]]\n' }, ['--default-public']);
        expect(site.files.get('a.html')).toContain('<a href="2026-03-01.html" class="wikilink">2026_03_01</a>');
    });

    it('links a page whose title holds a wikilink to the page itself, in the nav and the index', () => {
        site = publishSite({ 'my-page.md': '---\ntitle: Notes on [[Topic]]\n---\nText.\n', 'Topic.md': 'x\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        const item = '<a href="my-page.html" class="wikilink">Notes on </a><a href="topic.html" class="wikilink">Topic</a>';
        expect(site.files.get('topic.html')).toContain(`<li>${item}</li>`);
        expect(site.files.get('index.html')).toContain(`<li>${item}</li>`);
        expect(site.files.get('my-page.html')).toContain('<title>Notes on Topic</title>');
        expect(htmlFiles(site)).toEqual(['index.html', 'my-page.html', 'topic.html']);
        expect(site.stdout).toContain('generated 0 placeholder(s)');
    });

    it('links a title whose brackets do not pair up as plain text', () => {
        site = publishSite({ 'my-page.md': '---\ntitle: Open [[bracket\n---\nText.\n', 'Other.md': 'x\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(site.files.get('other.html')).toContain('<li><a href="my-page.html">Open bracket</a></li>');
    });

    it('warns of a link to a page that is not public, with a base URL too', () => {
        const notes = { 'Shown.md': '---\npublic: true\n---\nSee [[Hidden]] and [[hidden]].\n', 'Hidden.md': 'x\n' };
        site = publishSite(notes, ['--base-url', '/docs']);
        expect(site.status).toBe(0);
        expect(site.stderr.match(/Shown links to non-public page "Hidden" \(dead link\)/g)).toHaveLength(1);
        expect(site.stdout).toContain('1 warning(s)');
        expect(site.stdout).toContain('generated 0 placeholder(s)');
        discard(site);
        site = publishSite(notes);
        expect(site.stderr.match(/Shown links to non-public page "Hidden" \(dead link\)/g)).toHaveLength(1);
    });
});

describe('which files are pages', () => {
    it('publishes a note named Nav in a subfolder, and uses only the nav.md at the root as the nav', () => {
        site = publishSite({ 'guides/Nav.md': 'GUIDE-NAV-TEXT\n', 'A.md': 'x\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(holding(site, 'GUIDE-NAV-TEXT')).toEqual(['nav.html']);
        expect(site.stdout).toContain('Converted 2 page(s)');
        expect(site.stdout).not.toContain('custom navigation');
    });

    it('does not make AGENTS.md and CLAUDE.md at the root public by default: they are written for coding agents', () => {
        site = publishSite({
            'AGENTS.md': 'AGENT-RULES-TEXT\n',
            'claude.md': 'CLAUDE-IMPORT-TEXT\n',
            'guides/AGENTS.md': 'A-NOTE-ABOUT-AGENTS\n',
            'A.md': 'x\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(holding(site, 'AGENT-RULES-TEXT')).toEqual([]);
        expect(holding(site, 'CLAUDE-IMPORT-TEXT')).toEqual([]);
        // A note of the same name in another folder is a note
        expect(holding(site, 'A-NOTE-ABOUT-AGENTS')).toEqual(['agents.html']);
        expect(htmlFiles(site)).toEqual(['a.html', 'agents.html', 'index.html']);
    });

    it('publishes a root AGENTS.md whose own front matter says it is public', () => {
        site = publishSite({ 'AGENTS.md': '---\npublic: true\n---\nAGENT-RULES-TEXT\n', 'A.md': '---\npublic: true\n---\nx\n' });
        expect(site.status).toBe(0);
        expect(holding(site, 'AGENT-RULES-TEXT')).toEqual(['agents.html']);
    });

    it('uses a root nav file in any case as the nav', () => {
        site = publishSite({ 'Nav.md': '- [[A]] CUSTOM-NAV\n', 'A.md': 'x\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(site.stdout).toContain('Using custom navigation from Nav.md');
        expect(site.files.get('a.html')).toContain('CUSTOM-NAV');
        expect(htmlFiles(site)).toEqual(['a.html', 'index.html']);
    });

    it('publishes a note whose extension is .MD', () => {
        site = publishSite({ 'Upper.MD': 'UPPER-TEXT\n', 'A.md': '[[Upper]]\n', 'Secret.ENC.MD': 'ENCRYPTED-TEXT\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(holding(site, 'UPPER-TEXT')).toEqual(['upper.html']);
        expect(site.files.get('a.html')).toContain('href="upper.html"');
        expect(holding(site, 'ENCRYPTED-TEXT')).toEqual([]);
    });

    it('does not read folders whose name starts with a dot', () => {
        site = publishSite({ '.trash/Old.md': 'TRASH-TEXT\n', 'sub/.hidden/Deep.md': 'HIDDEN-TEXT\n', '.obsidian/Config.md': 'CONFIG-TEXT\n', 'A.md': 'x\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(htmlFiles(site)).toEqual(['a.html', 'index.html']);
        expect([...site.files.values()].join('\n')).not.toMatch(/TRASH-TEXT|HIDDEN-TEXT|CONFIG-TEXT/);
    });

    it('says which symbolic links it did not follow', () => {
        site = publishSite({ 'A.md': 'x\n' }, ['--default-public']);
        writeTree(site.dir, { 'elsewhere/Linked.md': 'LINKED-TEXT\n' });
        fs.symlinkSync(path.join(site.dir, 'elsewhere', 'Linked.md'), path.join(site.input, 'Linked.md'));
        const run = runCli(['--input', site.input, '--output', site.output, '--default-public']);
        expect(run.status).toBe(0);
        expect(run.stdout).toContain('[skipped] Linked.md (a symbolic link: links are not followed)');
    });
});

describe('scripts and headings', () => {
    it('puts the Mermaid script before the closing body tag, not in text that shows the tag', () => {
        site = publishSite({ 'A.md': '<!-- layout ends with </body> -->\n\n```mermaid\ngraph TD\n  A --> B\n```\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        const page = site.files.get('a.html')!;
        expect(page).toContain('<!-- layout ends with </body> -->');
        expect(page.match(/mermaid\.initialize/g)).toHaveLength(1);
        expect(page.indexOf('mermaid.initialize')).toBeGreaterThan(page.indexOf('</article>'));
        expect(page.trimEnd().endsWith('</script>\n</body>\n</html>')).toBe(true);
    });

    it('shows one level-1 heading on a blog post that starts with a comment', () => {
        site = publishSite({ 'Post.md': '<!-- note -->\n\n# The Title\n\nText.\n' }, ['--default-public', '--layout', 'blog']);
        expect(site.status).toBe(0);
        const page = site.files.get('post.html')!;
        expect(page.match(/<h1[\s>]/g)).toHaveLength(1);
        expect(page).toContain('<h1 id="the-title" class="post-title">The Title</h1>');
        expect(page).toContain('<!-- note -->');
    });

    it('names the page a fault happens on, says the output is untouched, and exits with 1', () => {
        // A layout folder where the layout should be a file makes the read fail while the page is wrapped
        site = publishSite({ 'A.md': 'x\n' }, ['--default-public']);
        fs.mkdirSync(path.join(site.dir, 'layouts', 'docs.html'), { recursive: true });
        fs.writeFileSync(path.join(site.output, 'keep.txt'), 'the site published before');
        const run = runCli(['--input', site.input, '--output', site.output, '--default-public', '--layouts', path.join(site.dir, 'layouts')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('asnotes-publish stopped: Could not convert A.md: ');
        expect(run.stderr).toContain('Nothing was written: the output folder is as it was.');
        expect(run.stderr).toContain('Details, for a bug report:');
        expect(fs.readFileSync(path.join(site.output, 'keep.txt'), 'utf-8')).toBe('the site published before');
    });
});

describe('settings', () => {
    it('shows the --site-title in the header', () => {
        site = publishSite({ 'A.md': 'x\n' }, ['--default-public']);
        writeTree(site.dir, { 'includes/header.html': '<span class="brand">{{site-title}}</span>' });
        const run = runCli(['--input', site.input, '--output', site.output, '--default-public', '--includes', path.join(site.dir, 'includes'), '--site-title', 'My Site']);
        expect(run.status).toBe(0);
        expect(fs.readFileSync(path.join(site.output, 'a.html'), 'utf-8')).toContain('<span class="brand">My Site</span>');
    });

    it('stops for a config value of the wrong type, and publishes nothing', () => {
        site = publishSite({ 'A.md': '---\npublic: true\n---\nx\n', 'Draft.md': '---\npublic: true\ndraft: true\n---\nDRAFT-TEXT\n', 'private/P.md': 'PRIVATE-TEXT\n' });
        fs.writeFileSync(path.join(site.dir, 'config.json'), JSON.stringify({ inputDir: './notes', outputDir: './site2', defaultPublic: 'false', includeDrafts: 'false', exclude: 'private' }));
        const run = runCli(['--config', path.join(site.dir, 'config.json')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('"defaultPublic" must be true or false');
        expect(run.stderr).toContain('"exclude" must be a list of text');
        expect(fs.existsSync(path.join(site.dir, 'site2'))).toBe(false);
    });

    it('shows the options and exits with 0 for --help', () => {
        const run = runCli(['--help']);
        expect(run.status).toBe(0);
        expect(run.stdout).toContain('Usage: asnotes-publish');
        expect(run.stdout).toContain('--site-title <text>');
    });
});

describe('stylesheets', () => {
    it('copies two stylesheets of the same name to files of their own, and links both', () => {
        site = publishSite({ 'A.md': 'x\n', 'one/style.css': 'FIRST-STYLES', 'two/style.css': 'SECOND-STYLES' }, ['--default-public']);
        const run = runCli(['--input', site.input, '--output', site.output, '--default-public', '--exclude', 'one', '--exclude', 'two',
            '--stylesheet', path.join(site.input, 'one', 'style.css'), '--stylesheet', path.join(site.input, 'two', 'style.css')]);
        expect(run.status).toBe(0);
        const css = fs.readdirSync(site.output).filter((name) => name.startsWith('style'));
        expect(css).toHaveLength(2);
        const page = fs.readFileSync(path.join(site.output, 'a.html'), 'utf-8');
        for (const name of css) expect(page).toContain(`<link rel="stylesheet" href="${name}">`);
        expect(css.map((name) => fs.readFileSync(path.join(site!.output, name), 'utf-8')).sort()).toEqual(['FIRST-STYLES', 'SECOND-STYLES']);
    });
});
