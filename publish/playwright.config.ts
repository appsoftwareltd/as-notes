import { defineConfig, devices } from '@playwright/test';

/**
 * Site tests: the docs and the blog published by this checkout's publisher, served as a static
 * host would, crawled in Chromium (or Firefox with E2E_BROWSER=firefox).
 *
 *   npm run test:site
 *
 * The publisher is built, then test-site/build-sites.mjs publishes both into test-site/out/ (a
 * first-time cost with a timeout of its own). Docs on port 5292, blog on 5293, never reused.
 */
const BROWSER = process.env.E2E_BROWSER === 'firefox' ? 'firefox' : 'chromium';
const suffix = BROWSER === 'firefox' ? '-firefox' : '';

export default defineConfig({
    testDir: './test-site',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    outputDir: `test-results${suffix}`,
    reporter: [['html', { open: 'never', outputFolder: `playwright-report${suffix}` }], ['list']],
    use: { trace: 'on-first-retry', screenshot: 'only-on-failure' },
    projects: [
        BROWSER === 'firefox'
            ? { name: 'firefox', use: { ...devices['Desktop Firefox'] } }
            : { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ],
    webServer: [
        {
            // Build the publisher first, so the sites are published by this source and not an earlier build
            command: 'node build.mjs && node test-site/build-sites.mjs && node test-site/serve.mjs test-site/out/docs 5292',
            url: 'http://127.0.0.1:5292/__health',
            reuseExistingServer: false,
            timeout: 120_000,
        },
        {
            command: 'node test-site/serve.mjs test-site/out/blog 5293',
            url: 'http://127.0.0.1:5293/__health',
            reuseExistingServer: false,
            timeout: 120_000,
        },
    ],
});
