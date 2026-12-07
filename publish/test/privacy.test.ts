import { afterEach, describe, expect, it } from 'vitest';
import { discard, publishSite, type PublishedSite } from './publishSite.js';

/**
 * A page that says it is private, or a draft, is never written: not its text, not its title,
 * not a line in the nav, the sitemap or the feed. When a page's `public` or `draft` cannot be
 * read, the run stops and names the page, and the site published before stays as it was.
 */
describe('private and draft pages', () => {
    let site: PublishedSite | undefined;
    afterEach(() => {
        if (site) discard(site);
        site = undefined;
    });
    const everything = (s: PublishedSite) => [...s.files.values()].join('\n');

    it('judges two files of the same name in different folders each on its own front matter', () => {
        site = publishSite({
            'a/Notes.md': '---\npublic: true\n---\nOPEN-TEXT\n',
            'b/Notes.md': '---\npublic: false\ntitle: PRIVATE-TITLE\n---\nPRIVATE-TEXT\n',
            'Other.md': '---\npublic: true\n---\nSee [[Notes]].\n',
        });
        expect(site.status).toBe(0);
        expect(everything(site)).not.toContain('PRIVATE-TEXT');
        expect(everything(site)).not.toContain('PRIVATE-TITLE');
        expect(site.files.get('notes.html')).toContain('OPEN-TEXT');
        // The link leads to the public page, and the log says which file it is
        expect(site.files.get('other.html')).toContain('href="notes.html"');
        expect(site.stderr).toContain('[[Notes]] links to "a/Notes.md"');
        expect(site.stdout).toContain('Skipped 1 non-public page(s)');
    });

    it('does the same whichever folder comes first, and for a draft under --default-public', () => {
        site = publishSite({
            'a/Notes.md': '---\ndraft: true\n---\nPRIVATE-TEXT\n',
            'b/Notes.md': 'OPEN-TEXT\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(everything(site)).not.toContain('PRIVATE-TEXT');
        expect(site.files.get('notes.html')).toContain('OPEN-TEXT');
    });

    it('publishes two public files of the same name to files of their own', () => {
        site = publishSite({
            'a/Notes.md': 'FIRST-TEXT\n',
            'b/Notes.md': 'SECOND-TEXT\n',
            'index.md': '[[Notes]]\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        const holding = (text: string) => [...site!.files].filter(([name, html]) => name !== 'index.html' && html.includes(text)).map(([name]) => name);
        expect(holding('FIRST-TEXT')).toEqual(['notes.html']);
        expect(holding('SECOND-TEXT')).toHaveLength(1);
        expect(holding('SECOND-TEXT')[0]).toMatch(/^notes-[0-9a-f]{8}\.html$/);
        // Both are in the nav and the sitemap
        expect(site.files.get('index.html')).toContain(`href="${holding('SECOND-TEXT')[0]}"`);
        expect(site.files.get('sitemap.xml')).toContain(holding('SECOND-TEXT')[0]);
    });

    it.each([
        'public: false # keep private',
        'public: "false"',
        "public: 'false'",
        'public: off',
        'public: No',
        'Public: FALSE',
        'draft: true  # not ready',
        'draft: "true"',
        'draft: on',
        'draft: Yes',
    ])('does not publish a page with "%s" under --default-public', (flag) => {
        site = publishSite({
            'Hidden.md': `---\ntitle: PRIVATE-TITLE\n${flag}\ndate: 2026-01-02\n---\nPRIVATE-TEXT\n`,
            'Shown.md': 'OPEN-TEXT [[Hidden]]\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(everything(site)).not.toContain('PRIVATE-TEXT');
        expect(everything(site)).not.toContain('PRIVATE-TITLE');
        expect([...site.files.keys()].filter((name) => name.endsWith('.html')).sort()).toEqual(['index.html', 'shown.html']);
        expect(site.stderr).toContain('Shown links to non-public page "Hidden" (dead link)');
    });

    it('reads flags in front matter that is indented as a whole', () => {
        site = publishSite({
            'Hidden.md': '---\n public: false\n title: PRIVATE-TITLE\n---\nPRIVATE-TEXT\n',
            'Shown.md': 'OPEN-TEXT\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(everything(site)).not.toContain('PRIVATE-T');
    });

    it.each([
        ['a value that is not true or false', '---\npublic: maybe\n---\nPRIVATE-TEXT\n', '"public: maybe" on line 2'],
        ['a flag out of line with the keys above it', '---\ntitle: Sample\n public: false\n---\nPRIVATE-TEXT\n', '"public" on line 3 is indented differently'],
        ['front matter that never closes', '---\npublic: false\n\nPRIVATE-TEXT\n', 'no "---" line closes the front matter'],
        ['a line that is not YAML', '---\ndraft: true\nstray words\n---\nPRIVATE-TEXT\n', 'line 3 ("stray words")'],
        ['front matter under a blank line', '\n---\npublic: false\n---\nPRIVATE-TEXT\n', 'does not start on the first line'],
    ])('stops, names the page and writes nothing for %s', (_what, page, message) => {
        site = publishSite({ 'sub/Unclear.md': page, 'Shown.md': 'OPEN-TEXT\n' }, ['--default-public'], { 'old.html': 'the site published before' });
        expect(site.status).toBe(1);
        expect(site.stderr).toContain('sub/Unclear.md: ');
        expect(site.stderr).toContain(message);
        expect(site.stderr).not.toContain('PRIVATE-TEXT');
        // The output folder is as it was
        expect([...site.files]).toEqual([['old.html', 'the site published before']]);
    });

    it('names every page that cannot be read in one run', () => {
        site = publishSite({ 'One.md': '---\npublic: maybe\n---\n', 'Two.md': '---\ndraft: perhaps\n---\n', 'Shown.md': 'x\n' }, ['--default-public']);
        expect(site.status).toBe(1);
        expect(site.stderr).toContain('One.md: "public: maybe"');
        expect(site.stderr).toContain('Two.md: "draft: perhaps"');
    });

    it('publishes a page whose flag has no value by the default, and one with a readable flag', () => {
        site = publishSite({ 'Empty.md': '---\npublic:\ndraft: # later\n---\nEMPTY-TEXT\n', 'Shown.md': '---\npublic: yes\n---\nOPEN-TEXT\n' });
        expect(site.status).toBe(0);
        expect(everything(site)).not.toContain('EMPTY-TEXT');
        expect(site.files.get('shown.html')).toContain('OPEN-TEXT');
    });

    it('warns about an assets or retina value it cannot read, and goes on', () => {
        site = publishSite({ 'Shown.md': '---\nretina: sometimes\n---\nOPEN-TEXT\n' }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(site.stderr).toContain('Shown.md: "retina: sometimes" on line 2 is not a value that can be read.');
    });

    it('does not publish a static page that says it is private or a draft, nor an encrypted file', () => {
        site = publishSite({
            'Shown.md': 'OPEN-TEXT [[Hidden]] [[Draft]]\n',
            'static/Hidden.md': '---\npublic: false\n---\nPRIVATE-TEXT\n',
            'static/Draft.md': '---\ndraft: true\n---\nPRIVATE-DRAFT\n',
            'static/Open.md': 'STATIC-TEXT\n',
            'static/Secret.enc.md': 'ENCRYPTED-TEXT\n',
        }, ['--default-public']);
        expect(site.status).toBe(0);
        expect(everything(site)).not.toContain('PRIVATE-');
        expect(everything(site)).not.toContain('ENCRYPTED-TEXT');
        expect(site.files.get('open.html')).toContain('STATIC-TEXT');
        expect(site.stdout).toContain('[static] Hidden.md skipped (public: false)');
        expect(site.stdout).toContain('[static] Secret.enc.md skipped (encrypted)');
    });

    it('stops for a static page whose flag cannot be read', () => {
        site = publishSite({ 'Shown.md': 'x\n', 'static/legal/Terms.md': '---\npublic: nope\n---\nPRIVATE-TEXT\n' }, ['--default-public']);
        expect(site.status).toBe(1);
        expect(site.stderr).toContain('static/legal/Terms.md: "public: nope"');
    });
});
