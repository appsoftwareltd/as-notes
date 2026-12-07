import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The hidden view that draws Mermaid diagrams (inline-editor/mermaid/webview-manager.ts): what
 * its page may load, and when it takes the sidebar to get itself made.
 */
const host = vi.hoisted(() => ({
    commands: [] as string[],
    provider: undefined as { resolveWebviewView(view: unknown): void } | undefined,
}));

vi.mock('vscode', () => ({
    ColorThemeKind: { Dark: 2, HighContrast: 3 },
    Uri: { joinPath: (base: { path: string }, ...parts: string[]) => ({ path: [base.path, ...parts].join('/') }) },
    commands: { executeCommand: async (command: string) => void host.commands.push(command) },
    window: {
        activeColorTheme: { kind: 1 },
        registerWebviewViewProvider: (_id: string, provider: { resolveWebviewView(view: unknown): void }) => {
            host.provider = provider;
            return { dispose() { } };
        },
    },
}));

import { MermaidWebviewManager } from '../inline-editor/mermaid/webview-manager';

const webview = {
    cspSource: 'https://sample.vscode-cdn.test',
    asWebviewUri: (uri: { path: string }) => `https://sample.vscode-cdn.test${uri.path}`,
    options: {},
    html: '',
    onDidReceiveMessage: () => ({ dispose() { } }),
};
const context = { extensionUri: { path: '/ext' }, subscriptions: [] as unknown[] } as never;

beforeEach(() => {
    vi.useFakeTimers();
    host.commands.length = 0;
    host.provider = undefined;
});
afterEach(() => vi.useRealTimers());

describe('the Mermaid view page', () => {
    const page = () => new MermaidWebviewManager().getWebviewContent(webview as never, { path: '/ext' } as never);
    const policy = (html: string) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1] ?? '';

    it('may load its own script and inline styles, pictures as data, and nothing from the network', () => {
        const html = page();
        const directives = Object.fromEntries(policy(html).split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.split(/\s+/)[0], d.split(/\s+/).slice(1)]));
        const nonce = /'nonce-([^']+)'/.exec(policy(html))?.[1];

        expect(nonce).toMatch(/^[0-9a-f]{32}$/);
        expect(directives).toEqual({
            'default-src': ["'none'"],
            'img-src': ['data:'],
            'style-src': [webview.cspSource, "'unsafe-inline'"],
            'script-src': [`'nonce-${nonce}'`, webview.cspSource],
        });
        // A diagram can ask Mermaid for an image or a font at any address (themeCSS, an img
        // in a label): with no source that allows it, the view fetches nothing.
        expect(policy(html)).not.toMatch(/https?:(?!\/\/sample\.vscode-cdn\.test)|\*|connect-src|unsafe-eval/);
    });

    it('runs only the script it wrote, which loads the bundled Mermaid', () => {
        const html = page();
        const nonce = /'nonce-([^']+)'/.exec(policy(html))![1];
        const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]!.trim());
        expect(scripts).toEqual([`type="module" nonce="${nonce}"`]);
        expect(html).toContain("import mermaid from 'https://sample.vscode-cdn.test/ext/dist/webview/mermaid.js';");
        // The policy is read before anything it governs.
        expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<style'));
    });

    it('has a nonce of its own each time it is made', () => {
        expect(policy(page())).not.toBe(policy(page()));
    });
});

describe('the Mermaid view and the sidebar', () => {
    it('leaves the sidebar alone when the extension starts', async () => {
        new MermaidWebviewManager().initialize(context);
        await vi.advanceTimersByTimeAsync(10_000);

        expect(host.provider).toBeDefined();
        expect(host.commands).toEqual([]);
    });

    it('opens its view once, when the first diagram is to be drawn, then goes back to the Explorer', async () => {
        const manager = new MermaidWebviewManager();
        manager.initialize(context);

        const first = manager.waitForWebview();
        const second = manager.waitForWebview();
        await vi.advanceTimersByTimeAsync(1);
        expect(host.commands).toEqual(['as-notes.mermaidRenderer.focus']);

        // VS Code makes the view.
        host.provider!.resolveWebviewView({ webview });
        await first;
        await second;
        await vi.advanceTimersByTimeAsync(200);
        expect(host.commands).toEqual(['as-notes.mermaidRenderer.focus', 'workbench.view.explorer']);

        await manager.waitForWebview();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(host.commands).toHaveLength(2);
    });

    it('does not touch the sidebar when the person has already opened the view', async () => {
        const manager = new MermaidWebviewManager();
        manager.initialize(context);
        host.provider!.resolveWebviewView({ webview });

        await manager.waitForWebview();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(host.commands).toEqual([]);
    });
});
