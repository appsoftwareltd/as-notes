import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests for the extension's webviews, outside VS Code (test-e2e/).
 *
 * test-webview/server.mjs serves harness pages that load the built webview bundles
 * (dist/webview, from `npm run build`) with a fake host in place of the extension. They run
 * in Chromium, or in Firefox with E2E_BROWSER=firefox. Port 5290, never reused.
 */
const PORT = Number(process.env.WEBVIEW_PORT ?? 5290);
const BROWSER = process.env.E2E_BROWSER === 'firefox' ? 'firefox' : 'chromium';
const suffix = BROWSER === 'firefox' ? '-firefox' : '';

export default defineConfig({
    testDir: './test-e2e',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    outputDir: `test-results${suffix}`,
    reporter: [['html', { open: 'never', outputFolder: `playwright-report${suffix}` }], ['list']],
    use: {
        baseURL: `http://127.0.0.1:${PORT}`,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
    },
    projects: [
        BROWSER === 'firefox'
            ? {
                  name: 'firefox',
                  use: {
                      ...devices['Desktop Firefox'],
                      launchOptions: { firefoxUserPrefs: { 'ui.primaryPointerCapabilities': 6, 'ui.allPointerCapabilities': 6 } },
                  },
              }
            : { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ],
    webServer: {
        command: `node test-webview/server.mjs ${PORT}`,
        url: `http://127.0.0.1:${PORT}/health`,
        reuseExistingServer: false,
        timeout: 15_000,
    },
});
