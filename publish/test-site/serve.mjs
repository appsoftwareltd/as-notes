#!/usr/bin/env node
/**
 * Serve one published site as a static host would: `node test-site/serve.mjs <dir> <port>`.
 * A path without an extension is tried as `<path>.html` and `<path>/index.html`.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const root = resolve(process.argv[2]);
const port = Number(process.argv[3]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm' };

async function file(path) {
    try {
        if ((await stat(path)).isFile()) return path;
    } catch { /* try the next */ }
    return null;
}

createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/__health') return res.writeHead(200).end('ok');
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const base = join(root, rel);
    const found = (await file(base)) ?? (await file(`${base}.html`)) ?? (await file(join(base, 'index.html')));
    if (!found || !found.startsWith(root)) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    res.writeHead(200, { 'content-type': TYPES[extname(found).toLowerCase()] ?? 'application/octet-stream' });
    res.end(await readFile(found));
}).listen(port, '127.0.0.1', () => console.log(`serving ${root} on http://127.0.0.1:${port}`));
