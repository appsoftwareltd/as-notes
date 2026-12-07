import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import * as nodePath from 'path';

/**
 * Where a markdown link or image of a note leads (inline-editor/link-targets.ts). A link to a
 * file names the file as it is called on disk: percent-escapes are read and a `#heading` is not
 * part of the name. And nothing written in a note becomes a command of the editor, other than
 * the one that goes to a heading.
 *
 * Fixed seed and run count. `LINKTARGET_FUZZ_RUNS` and `LINKTARGET_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.LINKTARGET_FUZZ_SEED;
    return { numRuns: Number(process.env.LINKTARGET_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

vi.mock('vscode', () => {
    // As much of vscode.Uri as link targets use, for file and web addresses.
    class Uri {
        constructor(public scheme: string, public path: string, public fragment = '') { }
        get fsPath() { return this.path; }
        static file(path: string) { return new Uri('file', path); }
        static parse(text: string) {
            const m = /^([a-z][a-z0-9+.-]*):(.*?)(?:#(.*))?$/i.exec(text);
            if (!m) { throw new Error('not a uri'); }
            return new Uri(m[1]!.toLowerCase(), m[2]!, m[3] ?? '');
        }
        static joinPath(base: Uri, ...parts: string[]) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            return new Uri(base.scheme, (require('path') as typeof import('path')).posix.join(base.path, ...parts), '');
        }
        with(change: { fragment?: string }) { return new Uri(this.scheme, this.path, change.fragment ?? this.fragment); }
        toString() { return `${this.scheme}:${this.path}${this.fragment ? `#${this.fragment}` : ''}`; }
    }
    return { Uri };
});

import * as vscode from 'vscode';
import { resolveImageTarget, resolveLinkTarget } from '../inline-editor/link-targets';

const document = vscode.Uri.file('/home/sample/notes/Journal/2026-12-07.md');
const HERE = '/home/sample/notes/Journal';

/** A file name as it is on disk, with the characters a link must escape. */
const fileName = fc.constantFrom('Garden plan.md', 'Plan.md', 'a&b.md', '100% sure.md', 'Q?.md', '日記.md', 'x y z.png', 'Notes(2026).md', "it's.md");
const folder = fc.constantFrom('', '../', 'Deep/er/', '../Other folder/');
/** How a person or a tool writes that name in a link. */
const written = (name: string, how: number) => (how === 0 ? encodeURIComponent(name) : how === 1 ? encodeURI(name).replace(/#/g, '%23').replace(/\?/g, '%3F') : name.replace(/%/g, '%25'));

describe('where a link leads', () => {
    it('to the file as it is named on disk, whatever is escaped in the link', () => {
        fc.assert(
            fc.property(folder, fileName, fc.nat(2), (dir, name, how) => {
                const target = resolveLinkTarget(`${dir.split('/').map((s) => written(s, how)).join('/')}${written(name, how)}`, document);
                expect(target).toEqual({ kind: 'uri', uri: expect.objectContaining({ scheme: 'file', path: nodePath.posix.join(HERE, dir, name), fragment: '' }) });

                const image = resolveImageTarget(`${dir}${written(name, how)}#center`, document);
                expect(image).toMatchObject({ scheme: 'file', path: nodePath.posix.join(HERE, dir, name), fragment: '' });
            }),
            fuzz(500),
        );
    });

    it('to a heading of the file, not to a file named with the heading', () => {
        expect(resolveLinkTarget('Garden-plan.md#soil', document)).toEqual({
            kind: 'command',
            command: 'as-notes.navigateToAnchor',
            args: ['soil', `file:${HERE}/Garden-plan.md`],
        });
        expect(resolveLinkTarget('Garden%20plan.md#raised%20beds', document)).toEqual({
            kind: 'command',
            command: 'as-notes.navigateToAnchor',
            args: ['raised beds', `file:${HERE}/Garden plan.md`],
        });
        // A line of the file is for VS Code to open.
        expect(resolveLinkTarget('Plan.md#L12', document)).toEqual({ kind: 'uri', uri: expect.objectContaining({ path: `${HERE}/Plan.md`, fragment: 'L12' }) });
        // A heading of this note, as before.
        expect(resolveLinkTarget('#soil', document)).toEqual({ kind: 'command', command: 'as-notes.navigateToAnchor', args: ['soil', document.toString()] });
    });

    it('keeps an escape it cannot read as it is written', () => {
        expect(resolveLinkTarget('100%.md', document)).toEqual({ kind: 'uri', uri: expect.objectContaining({ path: `${HERE}/100%.md` }) });
    });

    it('never to a command of the editor, whatever the note says', () => {
        const scheme = fc.constantFrom('command:', 'COMMAND:', 'vscode:', 'javascript:', 'file:', 'http://', 'https://', 'mailto:', 'data:', '', '/', '#', ' command:');
        const rest = fc.constantFrom('workbench.action.terminal.new', 'as-notes.cleanWorkspace?%5B%5D', 'x#command:y', 'a/../../b', '//host/x', 'x', '');
        fc.assert(
            fc.property(scheme, rest, (s, r) => {
                const link = resolveLinkTarget(s + r, document);
                if (link?.kind === 'uri') { expect(link.uri.scheme).not.toBe('command'); }
                // The one command a link may run goes to a heading, in a file.
                if (link?.kind === 'command') {
                    expect(link.command).toBe('as-notes.navigateToAnchor');
                    expect(String(link.args[1])).toMatch(/^file:/);
                }
                const image = resolveImageTarget(s + r, document);
                if (image) { expect(image.scheme).not.toBe('command'); }
            }),
            fuzz(500),
        );
    });
});
