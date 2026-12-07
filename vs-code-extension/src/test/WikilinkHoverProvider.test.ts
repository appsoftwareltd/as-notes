import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
    Range: class { constructor(public sl: number, public sc: number, public el: number, public ec: number) { } },
    MarkdownString: class { supportThemeIcons = false; isTrusted: unknown; constructor(public value: string) { } },
    Hover: class { constructor(public contents: { value: string }, public range: unknown) { } },
}));

import { WikilinkService } from 'as-notes-common';
import { IndexService } from '../IndexService.js';
import { WikilinkHoverProvider } from '../WikilinkHoverProvider.js';

async function hoverText(lineText: string, column: number, index: IndexService, viaAlias: boolean): Promise<string> {
    const fileService = {
        resolveTargetUriCaseInsensitive: async () => ({ uri: { fsPath: '/notes/Plan.md' }, viaAlias }),
        fileExists: async () => true,
    };
    const provider = new WikilinkHoverProvider(new WikilinkService(), fileService as never, index);
    const document = { uri: { fsPath: '/notes/Source.md' }, lineCount: 1, lineAt: () => ({ text: lineText }) };
    const hover = await provider.provideHover(document as never, { line: 0, character: column } as never, {} as never);
    return (hover as unknown as { contents: { value: string } }).contents.value;
}

describe('WikilinkHoverProvider', () => {
    it('counts the links to a page, written in any case', async () => {
        const index = new IndexService(':memory:');
        await index.initInMemory();
        index.indexFileContent('Plan.md', 'Plan.md', '# Plan', 1);
        index.indexFileContent('Source.md', 'Source.md', 'see [[Plan]] and [[plan]]', 1);
        index.indexFileContent('Other.md', 'Other.md', '[[Plan]]', 1);

        expect(await hoverText('see [[Plan]] and [[plan]]', 6, index, false)).toContain('$(references) 3 backlinks');
        index.close();
    });

    it('counts the links to a page through an alias a file name cannot hold', async () => {
        const index = new IndexService(':memory:');
        await index.initInMemory();
        index.indexFileContent('Plan.md', 'Plan.md', '---\naliases: ["Project: Alpha"]\n---\n# Plan', 1);
        index.indexFileContent('Source.md', 'Source.md', '[[Project: Alpha]]', 1);

        expect(await hoverText('[[Project: Alpha]]', 4, index, true)).toContain('$(references) 1 backlink');
        index.close();
    });
});
