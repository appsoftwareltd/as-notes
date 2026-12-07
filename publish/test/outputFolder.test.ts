import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OutputPlan } from '../src/outputs.js';
import { readTree, runCli, writeTree } from './publishSite.js';

/**
 * Publishing replaces the output folder. It must never do so before the run is known to
 * succeed, and never when the folder could hold the notes themselves.
 */
describe('the output folder', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-output-test-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const page = '---\npublic: true\n---\nSample text.\n';
    const OLD_SITE = { 'index.html': 'old home', 'sitemap.xml': 'old sitemap', 'feed.xml': 'old feed', 'old-page.html': 'old page' };

    it('is refused when it is the input folder, and the notes stay', () => {
        writeTree(dir, { 'notes/Sample.md': page, 'notes/img/a.png': 'picture' });
        const run = runCli(['--input', path.join(dir, 'notes'), '--output', path.join(dir, 'notes')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('The output folder is the input folder');
        expect(run.stderr).toContain('Nothing was changed');
        expect([...readTree(dir).keys()].sort()).toEqual(['notes/Sample.md', 'notes/img/a.png']);
    });

    it('is refused when it is the input folder under another name', () => {
        writeTree(dir, { 'notes/Sample.md': page });
        fs.symlinkSync(path.join(dir, 'notes'), path.join(dir, 'link'));
        const run = runCli(['--input', path.join(dir, 'notes'), '--output', path.join(dir, 'link', '.')]);
        expect(run.status).toBe(1);
        expect(fs.existsSync(path.join(dir, 'notes', 'Sample.md'))).toBe(true);
    });

    it('is refused when it holds the input folder, and everything in it stays', () => {
        writeTree(dir, { 'site/notes/Sample.md': page, 'site/other/keep.txt': 'unrelated' });
        const run = runCli(['--input', path.join(dir, 'site', 'notes'), '--output', path.join(dir, 'site')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('is inside the output folder');
        expect([...readTree(dir).keys()].sort()).toEqual(['site/notes/Sample.md', 'site/other/keep.txt']);
    });

    it('is refused when it is a folder of the notes that holds other files', () => {
        writeTree(dir, { 'notes/Sample.md': page, 'notes/archive/Old.md': 'an old note', 'notes/archive/scan.pdf': 'a scan' });
        const run = runCli(['--input', path.join(dir, 'notes'), '--output', path.join(dir, 'notes', 'archive')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('holds files that are not a published site');
        expect([...readTree(dir).keys()].sort()).toEqual(['notes/Sample.md', 'notes/archive/Old.md', 'notes/archive/scan.pdf']);
    });

    it('is refused when it is a file', () => {
        writeTree(dir, { 'notes/Sample.md': page, 'out': 'a file' });
        const run = runCli(['--input', path.join(dir, 'notes'), '--output', path.join(dir, 'out')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('The output path is a file');
        expect(fs.readFileSync(path.join(dir, 'out'), 'utf-8')).toBe('a file');
    });

    it('may be a new, an empty or an earlier site folder inside the notes, and is not read as notes', () => {
        writeTree(dir, { 'notes/Sample.md': page });
        const input = path.join(dir, 'notes');
        const output = path.join(input, 'site');
        expect(runCli(['--input', input, '--output', output, '--default-public']).status).toBe(0);
        // A note left in the site folder by hand is not published by the next run, and the run replaces the folder
        fs.writeFileSync(path.join(output, 'Stray.md'), 'STRAY-TEXT');
        const again = runCli(['--input', input, '--output', output, '--default-public']);
        expect(again.status).toBe(0);
        expect([...readTree(output).keys()].sort()).toEqual(['feed.xml', 'index.html', 'retina.css', 'sample.html', 'sitemap.xml']);
        fs.rmSync(output, { recursive: true });
        fs.mkdirSync(output);
        expect(runCli(['--input', input, '--output', output]).status).toBe(0);
    });

    it('says so when the input folder does not exist', () => {
        const run = runCli(['--input', path.join(dir, 'nowhere'), '--output', path.join(dir, 'site')]);
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('Input folder not found');
    });

    describe('is left as it was by a run that fails', () => {
        const failing: [string, Record<string, string>, string[], string][] = [
            ['no markdown files', { 'readme.txt': 'no notes here' }, [], 'No .md files found'],
            ['no public pages', { 'Sample.md': 'not public\n' }, [], 'No public pages found'],
            ['a missing --asset', { 'Sample.md': page }, ['--asset', 'no-such-logo.png'], 'Asset not found'],
            ['an --asset that is a folder', { 'Sample.md': page, 'img/a.png': 'x' }, ['--asset', 'notes/img'], 'Asset not found'],
            ['two --asset files of one name', { 'Sample.md': page, 'a/logo.png': '1', 'b/logo.png': '2' }, ['--asset', 'notes/a/logo.png', '--asset', 'notes/b/logo.png'], 'Two --asset files have the name logo.png'],
            ['an option that is not one', { 'Sample.md': page }, ['--exlude', 'private'], 'Unknown option: --exlude'],
            ['a page whose flag cannot be read', { 'Sample.md': page, 'Odd.md': '---\npublic: maybe\n---\n' }, [], 'Odd.md: "public: maybe"'],
        ];
        it.each(failing)('%s', (_what, notes, args, message) => {
            writeTree(path.join(dir, 'notes'), notes);
            writeTree(path.join(dir, 'site'), OLD_SITE);
            const run = runCli(['--input', 'notes', '--output', 'site', ...args], dir);
            expect(run.status).toBe(1);
            expect(run.stderr).toContain(message);
            expect(Object.fromEntries(readTree(path.join(dir, 'site')))).toEqual(OLD_SITE);
        });
    });

    it('is replaced whole by a run that succeeds', () => {
        writeTree(path.join(dir, 'notes'), { 'Sample.md': page });
        writeTree(path.join(dir, 'site'), OLD_SITE);
        expect(runCli(['--input', 'notes', '--output', 'site'], dir).status).toBe(0);
        expect([...readTree(path.join(dir, 'site')).keys()].sort()).toEqual(['feed.xml', 'index.html', 'retina.css', 'sample.html', 'sitemap.xml']);
    });
});

describe('OutputPlan', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-plan-test-'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('writes what is planned, and removes what was there', () => {
        writeTree(dir, { 'out/old.txt': 'old', 'from.bin': 'copied' });
        const plan = new OutputPlan();
        plan.add('a.html', 'A.md', { content: '<p>a</p>' });
        plan.add('sub/deep/b.txt', 'B', { copyFrom: path.join(dir, 'from.bin') });
        plan.commit(path.join(dir, 'out'));
        expect(Object.fromEntries(readTree(path.join(dir, 'out')))).toEqual({ 'a.html': '<p>a</p>', 'sub/deep/b.txt': 'copied' });
    });

    it('lets a source plan its own path again, and keeps the last content', () => {
        const plan = new OutputPlan();
        expect(plan.add('a.html', 'A.md', { content: '' })).toBe('a.html');
        expect(plan.add('a.html', 'A.md', { content: 'final' })).toBe('a.html');
        expect(plan.paths()).toEqual(['a.html']);
    });

    it('gives a second source a path of its own, skips it or fails, as asked', () => {
        const plan = new OutputPlan();
        plan.add('img/a.png', 'one', { content: '1' });
        const renamed = plan.add('img/a.png', 'two', { content: '2' }, 'rename')!;
        expect(renamed).toMatch(/^img\/a-[0-9a-f]{8}\.png$/);
        expect(plan.add('img/a.png', 'three', { content: '3' }, 'skip')).toBeNull();
        expect(() => plan.add('img/a.png', 'four', { content: '4' })).toThrow('Two sources would be written to img/a.png: one and four');
        expect(plan.paths()).toEqual(['img/a.png', renamed]);
    });

    it('takes paths that differ only in case as one path', () => {
        const plan = new OutputPlan();
        plan.add('About.html', 'one', { content: '1' });
        expect(plan.isFree('about.html')).toBe(false);
        expect(plan.add('ABOUT.html', 'two', { content: '2' }, 'skip')).toBeNull();
    });

    it('does not plan a file where a folder is planned, nor a file under a file', () => {
        const plan = new OutputPlan();
        plan.add('legal/terms.html', 'one', { content: '1' });
        expect(plan.isFree('legal')).toBe(false);
        expect(plan.isFree('legal/terms.html/part')).toBe(false);
        expect(plan.add('legal', 'two', { content: '2' }, 'rename')).toMatch(/^legal-[0-9a-f]{8}$/);
    });

    it('refuses a path that leaves the output folder', () => {
        const plan = new OutputPlan();
        expect(() => plan.add('../outside.txt', 'one', { content: '' })).toThrow('Not a path inside the output folder');
        expect(() => plan.add('', 'one', { content: '' })).toThrow('Not a path inside the output folder');
    });
});
