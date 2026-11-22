/**
 * The published docs and blog, crawled from their home pages. Every page the sites link to
 * must exist, load without page errors, have a title, show no wikilink left unresolved outside
 * code, show every local image, and not scroll sideways on a phone.
 *
 * Requests that leave the machine (the Mermaid CDN, embeds) are answered with an empty
 * response, so the tests do not depend on the network.
 */
import { expect, test, type Page } from '@playwright/test';

const SITES = [
    { name: 'docs', origin: 'http://127.0.0.1:5292', knownBroken: [] as string[] },
    {
        name: 'blog',
        origin: 'http://127.0.0.1:5293',
        // Bug (content): "AS Notes - A Static Site Generator in your Markdown Knowledgebase" links
        // to the publisher's own source folders by relative path ([asnotes-publish.layouts.blog/
        // blog.html](...) and the folder listing beside it). They exist in the repository, not on
        // the published blog, so readers get 404s. The test fails when they are fixed: empty this.
        knownBroken: ['/asnotes-publish.includes.blog/ (404)', '/asnotes-publish.layouts.blog/blog.html (404)', '/asnotes-publish.themes.blog/dark.css (404)'],
    },
];

async function stayLocal(page: Page) {
    await page.context().route((url) => url.hostname !== '127.0.0.1', (route) => route.fulfill({ status: 204, body: '' }));
}

/** Every page reachable from the home page through same-site links. */
async function crawl(page: Page, origin: string): Promise<{ pages: string[]; broken: string[] }> {
    const seen = new Set<string>(['/']);
    const queue = ['/'];
    const broken: string[] = [];
    while (queue.length > 0) {
        const path = queue.shift()!;
        const response = await page.request.get(origin + path);
        if (response.status() !== 200) {
            broken.push(`${path} (${response.status()})`);
            continue;
        }
        if (!(response.headers()['content-type'] ?? '').includes('text/html')) continue;
        const html = await response.text();
        for (const [, href] of html.matchAll(/href="([^"#?]+)[^"]*"/g)) {
            if (/^(https?:|mailto:|tel:|data:|javascript:)/.test(href!)) continue;
            const target = new URL(href!, origin + path);
            if (target.origin !== origin) continue;
            if (!seen.has(target.pathname)) {
                seen.add(target.pathname);
                queue.push(target.pathname);
            }
        }
    }
    const missing = new Set(broken.map((b) => b.replace(/ \(\d+\)$/, '')));
    return { pages: [...seen].filter((p) => (p === '/' || p.endsWith('.html')) && !missing.has(p)), broken };
}

for (const site of SITES) {
    test.describe(`${site.name} site`, () => {
        test('every link leads to a page or file that exists', async ({ page }) => {
            const { pages, broken } = await crawl(page, site.origin);
            expect(pages.length).toBeGreaterThan(3);
            expect(broken.sort()).toEqual(site.knownBroken);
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
