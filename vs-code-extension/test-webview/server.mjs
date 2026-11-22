#!/usr/bin/env node
/**
 * Serves the webview harness pages (test-webview/*.html) and the built webview bundles
 * (dist/webview) on one port, for the Playwright suite and Bombadil:
 *
 *   node test-webview/server.mjs [port]     (default 5290)
 *
 * Run `npm run build` first: the harness loads the same dist/webview/*.js and *.css files the
 * extension gives VS Code.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] ?? 5290);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    if (path === '/health') return res.writeHead(200).end('ok');
    // Only the harness and the built webview files are served
    if (!path.startsWith('/test-webview/') && !path.startsWith('/dist/webview/')) return res.writeHead(404).end('not found');
    try {
        const body = await readFile(join(root, path));
        res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
        res.end(body);
    } catch {
        res.writeHead(404).end('not found');
    }
}).listen(port, '127.0.0.1', () => console.log(`webview harness on http://127.0.0.1:${port}/test-webview/kanban.html`));
