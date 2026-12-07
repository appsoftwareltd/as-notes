#!/usr/bin/env node
/**
 * Run Bombadil against the webviews in the browser harness (`npm run verify:ui`): it clicks,
 * types and drags at random and checks the rules a specification exports after every step.
 *
 *   npm run build                              first: the harness loads dist/webview
 *   npm run verify:ui                          the kanban board, for one minute
 *   npm run verify:ui -- kanban --time-limit 10m
 *   npm run verify:ui -- tasks                 tasks, search, calendar, safe, safe-locked,
 *                                              kanban-sidebar and backlinks are the others
 *   npm run verify:ui -- kanban --width 600    a narrow editor column
 *   npm run verify:ui -- kanban --headed       watch it work
 *
 * It serves test-webview/ on port 5291 (UI_PORT changes it) and stops it after. The browser is Playwright's
 * Chromium (`npx playwright install chromium`), started through
 * scripts/ui-properties/chrome-local-only.sh so nothing leaves the machine. The trace and
 * screenshots go to `reports/ui-properties/<stamp> <target>/`, which is not version controlled.
 * It exits 0 when no rule broke in the time given, and 2 when one did. It gates nothing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.UI_PORT ?? 5291);
const origin = `http://127.0.0.1:${PORT}`;

const TARGETS = {
    kanban: { path: '/test-webview/provider/kanban.html', spec: 'scripts/ui-properties/kanban.ts' },
    tasks: { path: '/test-webview/provider/tasks.html', spec: 'scripts/ui-properties/tasks.ts', width: '420' },
    search: { path: '/test-webview/provider/search.html', spec: 'scripts/ui-properties/search.ts', width: '420' },
    calendar: { path: '/test-webview/provider/calendar.html', spec: 'scripts/ui-properties/calendar.ts', width: '420' },
    safe: { path: '/test-webview/provider/safe.html', query: '?save=300&key=1', spec: 'scripts/ui-properties/safe.ts', width: '900' },
    'safe-locked': { path: '/test-webview/provider/safe-locked.html', query: '?key=1', spec: 'scripts/ui-properties/sidebar.ts', width: '420' },
    'kanban-sidebar': { path: '/test-webview/provider/kanban-sidebar.html', spec: 'scripts/ui-properties/sidebar.ts', width: '420' },
    backlinks: { path: '/test-webview/provider/backlinks.html', query: '?grouped=1', spec: 'scripts/ui-properties/sidebar.ts', width: '700' },
};

const args = process.argv.slice(2);
const flag = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args.splice(at, 2)[1] : null;
};
const timeLimit = flag('--time-limit') ?? '1m';
const askedWidth = flag('--width');
const headed = args.includes('--headed') && args.splice(args.indexOf('--headed'), 1).length > 0;
const name = args[0] ?? 'kanban';
const target = TARGETS[name];
if (!target) {
    console.error(`No such target "${name}". Targets: ${Object.keys(TARGETS).join(', ')}`);
    process.exit(64);
}

const width = askedWidth ?? target.width ?? '1280';

// The environment a Claude Code session on NixOS hands down stops browsers from starting.
const { LD_LIBRARY_PATH: _dropped, ...env } = process.env;
const server = spawn('node', ['test-webview/server.mjs', String(PORT)], { cwd: root, env, stdio: 'ignore' });
let status = 1;
try {
    for (let i = 0; i < 50; i++) {
        try {
            if ((await fetch(`${origin}/health`)).ok) break;
        } catch {
            await new Promise((r) => setTimeout(r, 100));
        }
    }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const output = join(root, 'reports', 'ui-properties', `${stamp} ${name}${askedWidth ? `-${askedWidth}` : ''}`);
    mkdirSync(dirname(output), { recursive: true });
    const run = spawnSync(
        'npx',
        ['bombadil', 'browser', 'test', ...(headed ? [] : ['--headless']), '--exit-on-violation', '--time-limit', timeLimit, '--width', width, '--height', '800',
            '--allow-url', `${origin}${target.path}*`, '--output-path', output, `${origin}${target.path}${target.query ?? ''}`, target.spec],
        { cwd: root, stdio: 'inherit', env: { ...env, CHROME_REAL: process.env.CHROME ?? chromium.executablePath(), CHROME: join(root, 'scripts/ui-properties/chrome-local-only.sh') } },
    );
    console.log(`\nTrace and screenshots: ${output}`);
    if (run.status === 2) console.log(`A rule broke. Look at the steps: npx bombadil browser inspect "${output}"`);
    status = run.status ?? 1;
} finally {
    server.kill('SIGTERM');
}
process.exit(status);
