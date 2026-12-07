/**
 * The published docs and blog, crawled from their home pages. Every page the sites link to
 * must exist, every heading a link names must be there, and every page must load without page
 * errors, have a title and ids of its own, show no wikilink left unresolved outside code, show
 * every local image, and not scroll sideways on a phone.
 *
 * Requests that leave the machine (the Mermaid CDN, embeds) are answered with an empty
 * response, so the tests do not depend on the network.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const SITES = [
    { name: 'docs', origin: 'http://127.0.0.1:5292' },
    { name: 'blog', origin: 'http://127.0.0.1:5293' },
];

async function stayLocal(page: Page) {
    await page.context().route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 204, body: '' }));
}

interface Crawl {
    /** The pages that exist */
    pages: string[];
    /** Links to pages or files that do not exist */
    broken: string[];
    /** Links that name a place in a page (`page.html#heading`, `#heading`) the page does not have */
    brokenAnchors: string[];
}

/** Every page reachable from the home page through same-site links. */
async function crawl(page: Page, origin: string): Promise<Crawl> {
    const seen = new Set<string>(['/']);
    const queue = ['/'];
    const broken: string[] = [];
    const ids = new Map<string, Set<string>>();
    const anchors: { from: string; to: string; id: string }[] = [];
    while (queue.length > 0) {
        const path = queue.shift()!;
        const response = await page.request.get(origin + path);
        if (response.status() !== 200) {
            broken.push(`${path} (${response.status()})`);
            continue;
        }
        if (!(response.headers()['content-type'] ?? '').includes('text/html')) continue;
        const html = await response.text();
        ids.set(path, new Set([...html.matchAll(/\sid="([^"]*)"/g)].map(([, id]) => id!)));
        for (const [, href, fragment] of html.matchAll(/href="([^"#?]*)(?:\?[^"#]*)?(?:#([^"]*))?"/g)) {
            if (/^(https?:|mailto:|tel:|data:|javascript:)/.test(href!)) continue;
            const target = new URL(href! || path, origin + path);
            if (target.origin !== origin) continue;
            if (fragment) anchors.push({ from: path, to: target.pathname, id: decodeURIComponent(fragment) });
            if (!seen.has(target.pathname)) {
                seen.add(target.pathname);
                queue.push(target.pathname);
            }
        }
    }
    const missing = new Set(broken.map((b) => b.replace(/ \(\d+\)$/, '')));
    // A link to a heading must name an id of the page it leads to
    const brokenAnchors = anchors
        .filter(({ to, id }) => ids.has(to) && !ids.get(to)!.has(id))
        .map(({ from, to, id }) => `${from}: ${to === from ? '' : to}#${id}`);
    return { pages: [...seen].filter((p) => (p === '/' || p.endsWith('.html')) && !missing.has(p)), broken, brokenAnchors };
}

for (const site of SITES) {
    test.describe(`${site.name} site`, () => {
        test('every link leads to a page or file that exists', async ({ page }) => {
            const { pages, broken } = await crawl(page, site.origin);
            expect(pages.length).toBeGreaterThan(3);
            expect(broken).toEqual([]);
        });

        test('every link to a heading names a heading of the page it leads to', async ({ page }) => {
            const { brokenAnchors } = await crawl(page, site.origin);
            expect(brokenAnchors).toEqual([]);
        });

        test('no page has two elements with the same id', async ({ page }) => {
            const { pages } = await crawl(page, site.origin);
            const repeated: string[] = [];
            for (const path of pages) {
                const html = await (await page.request.get(site.origin + path)).text();
                const ids = [...html.matchAll(/\sid="([^"]*)"/g)].map(([, id]) => id!);
                for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) repeated.push(`${path}: #${id}`);
            }
            expect(repeated).toEqual([]);
        });

        test('every link to a file in this repository on GitHub names one that exists', async ({ page }) => {
            const repository = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
            const missing: string[] = [];
            const { pages } = await crawl(page, site.origin);
            for (const path of pages) {
                const html = await (await page.request.get(site.origin + path)).text();
                for (const [, file] of html.matchAll(/href="https:\/\/github\.com\/appsoftwareltd\/as-notes\/(?:blob|tree)\/main\/([^"#?]+)/g)) {
                    if (!existsSync(join(repository, decodeURIComponent(file!)))) missing.push(`${path}: ${file}`);
                }
            }
            expect(missing).toEqual([]);
        });

        test('every page loads with a title, no page errors and no unresolved wikilink outside code', async ({ page }) => {
            test.setTimeout(120_000);
            await stayLocal(page);
            const { pages } = await crawl(page, site.origin);
            const problems: string[] = [];
            for (const path of pages) {
                const errors: string[] = [];
                const onError = (e: Error) => errors.push(e.message);
                page.on('pageerror', onError);
                await page.goto(site.origin + path);
                page.off('pageerror', onError);
                const title = await page.title();
                // Text outside code: wikilink syntax shown as an example in code is meant to be seen
                const prose = await page.evaluate(() => {
                    const copy = document.body.cloneNode(true) as HTMLElement;
                    copy.querySelectorAll('code, pre').forEach((el) => el.remove());
                    return copy.textContent ?? '';
                });
                // The blog's generated index is a list of posts under level-2 headings
                if (!(site.name === 'blog' && ['/', '/index.html'].includes(path)) && (await page.locator('h1').count()) !== 1) problems.push(`${path}: ${await page.locator('h1').count()} level-1 headings`);
                if ((await page.locator('.missing-page').count()) > 0) problems.push(`${path}: is a placeholder for a page nobody wrote`);
                if (!title.trim()) problems.push(`${path}: no <title>`);
                if (/\[\[[^\]\n]+\]\]/.test(prose)) problems.push(`${path}: shows an unresolved [[wikilink]]`);
                for (const e of errors) problems.push(`${path}: page error ${e}`);
            }
            expect(problems).toEqual([]);
        });

        test('every local image on every page loads', async ({ page }) => {
            test.setTimeout(120_000);
            await stayLocal(page);
            const { pages } = await crawl(page, site.origin);
            const missing: string[] = [];
            for (const path of pages) {
                await page.goto(site.origin + path);
                await page.waitForLoadState('load');
                const bad = await page.evaluate(() =>
                    [...document.images]
                        .filter((img) => img.src.startsWith(location.origin) && img.complete && img.naturalWidth === 0)
                        .map((img) => img.getAttribute('src')),
                );
                for (const src of bad) missing.push(`${path}: ${src}`);
            }
            expect(missing).toEqual([]);
        });

        test('no page scrolls sideways on a phone', async ({ page }) => {
            test.setTimeout(120_000);
            await stayLocal(page);
            await page.setViewportSize({ width: 390, height: 844 });
            const { pages } = await crawl(page, site.origin);
            const wide: string[] = [];
            for (const path of pages) {
                await page.goto(site.origin + path);
                const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
                if (overflow > 1) wide.push(`${path}: ${overflow}px`);
            }
            expect(wide).toEqual([]);
        });
    });
}
