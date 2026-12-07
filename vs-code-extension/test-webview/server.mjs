#!/usr/bin/env node
/**
 * Serves the webview harness pages (test-webview/*.html) and the built webview bundles
 * (dist/webview) on one port, for the Playwright suite and Bombadil:
 *
 *   node test-webview/server.mjs [port]     (default 5290)
 *
 * Run `npm run build` first: the harness loads the same dist/webview/*.js and *.css files the
 * extension gives VS Code. The pages under /test-webview/provider/ are the HTML of the
 * extension's own providers (render-providers.ts), with a fake host added.
 */
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] ?? 5290);
const require = createRequire(import.meta.url);

// The providers, with a stand-in for VS Code
const bundle = join(root, 'node_modules', '.cache', 'as-notes-webview', 'providers.cjs');
await esbuild.build({
    entryPoints: [join(root, 'test-webview', 'render-providers.ts')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    alias: { vscode: join(root, 'test-webview', 'vscode-stub.ts') },
    external: ['sql.js'],
    logLevel: 'error',
    // The kanban board panel makes its file watchers with a RelativePattern, which the stand-in
    // for VS Code does not have yet: it is added here until vscode-stub.ts exports one.
    plugins: [{
        name: 'vscode-stub-relative-pattern',
        setup(build) {
            build.onLoad({ filter: /[\\/]vscode-stub\.ts$/ }, async (args) => {
                const source = await readFile(args.path, 'utf8');
                const has = /export (class|const) RelativePattern\b/.test(source);
                return { contents: has ? source : `${source}\nexport class RelativePattern { constructor(readonly base: unknown, readonly pattern: string) { } }\n`, loader: 'ts' };
            });
        },
    }],
});
const { render, NOTES } = require(bundle);

/** A provider's page with the theme and its fake host, under the provider's own CSP. */
let lastRender = Promise.resolve();
async function providerPage(name, query) {
    // One at a time: the providers share the stand-in's one webview
    const rendered = lastRender.then(() => render(name, query));
    lastRender = rendered.catch(() => undefined);
    const html = await rendered;
    if (html === null) return null;
    const host = { safe: 'fake-safe-host.js', kanban: 'fake-kanban-host.js' }[name] ?? 'fake-sidebar-hosts.js';
    const nonce = /script-src 'nonce-([^']+)'/.exec(html)?.[1];
    // The backlinks panel's rules check each place against the sample notes it was made from
    const notes = name === 'backlinks' ? `<script nonce="${nonce}">window.__notes = ${JSON.stringify(NOTES).replace(/</g, '\\u003c')};</script>` : '';
    return html.replace('<head>', `<head><link rel="icon" href="data:,">${notes}<script nonce="${nonce}" src="/test-webview/${host}"></script>`).replace('</head>', '<link rel="stylesheet" href="/test-webview/vscode-theme.css"></head>');
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    if (path === '/health') return res.writeHead(200).end('ok');
    const provider = /^\/test-webview\/provider\/([a-z-]+)\.html$/.exec(path)?.[1];
    if (provider) {
        const page = await providerPage(provider, new URL(req.url, 'http://x').searchParams).catch((err) => { console.error(err); return null; });
        return page === null ? res.writeHead(404).end('not found') : res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
    }
    // Only the harness and the built webview files are served
    if (!path.startsWith('/test-webview/') && !path.startsWith('/dist/webview/')) return res.writeHead(404).end('not found');
    try {
        const body = await readFile(join(root, path));
        res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
        res.end(body);
    } catch {
        res.writeHead(404).end('not found');
    }
}).listen(port, '127.0.0.1', () => console.log(`webview harness on http://127.0.0.1:${port}/test-webview/provider/kanban.html`));
