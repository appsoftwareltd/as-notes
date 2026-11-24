#!/usr/bin/env node
/**
 * Smoke tests in a real VS Code (`npm run test:vscode`): the extension activates on a notes
 * folder, indexes it, offers its pages in wikilink completion, and keeps the index in step when
 * files are created and deleted.
 *
 * VS Code is downloaded once into .vscode-test/ (a first-time cost, outside any test's
 * timeout). VSCODE_EXECUTABLE runs an installed VS Code instead. Each run copies the fixture
 * notes (test-vscode/fixture-notes) to a temporary folder and uses a temporary profile with
 * other extensions disabled, so it never touches your own VS Code settings or notes.
 *
 * When Xvfb is installed, VS Code runs on a private virtual display, so no window opens on your
 * screen. In CI, run it under xvfb-run. A run that is not over in TEST_TIMEOUT_MS stops VS Code
 * and prints the end of its logs. KEEP=1 keeps the temporary folder.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

const TEST_TIMEOUT_MS = 180_000;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Start Xvfb on a display it picks itself. Null when it is not installed. */
function startXvfb() {
    return new Promise((resolve) => {
        const child = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
        let out = '';
        child.on('error', () => resolve(null));
        child.on('exit', () => resolve(null));
        // Xvfb writes the display number once it accepts connections
        child.stdio[3].on('data', (chunk) => {
            out += chunk;
            if (out.includes('\n')) resolve({ child, display: `:${out.trim()}` });
        });
    });
}

/**
 * This process's environment without what stops a VS Code from starting: the libraries a Claude
 * Code session on NixOS hands down, and the variables a VS Code terminal sets (with
 * ELECTRON_RUN_AS_NODE the binary starts as plain Node and opens no window).
 */
function vscodeEnv(display) {
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
        if (name === 'LD_LIBRARY_PATH' || name === 'NODE_OPTIONS' || name.startsWith('VSCODE_') || name.startsWith('ELECTRON_')) delete env[name];
    }
    if (display) {
        delete env.WAYLAND_DISPLAY;
        Object.assign(env, { DISPLAY: display, XDG_SESSION_TYPE: 'x11' });
    }
    return env;
}

function printLogs(folder) {
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
        if (!/^(main|renderer|exthost)\.log$/.test(entry.name)) continue;
        const lines = readFileSync(join(entry.parentPath, entry.name), 'utf-8').trim().split('\n');
        console.error(`\n--- ${entry.name}, last lines ---\n${lines.slice(-15).join('\n')}`);
    }
}

const executable = process.env.VSCODE_EXECUTABLE ?? (await downloadAndUnzipVSCode(process.env.VSCODE_VERSION ?? 'stable'));

const scratch = mkdtempSync(join(tmpdir(), 'as-notes-vscode-'));
const notes = join(scratch, 'notes');
const profile = join(scratch, 'profile');
const results = join(scratch, 'results.json');
cpSync(join(root, 'test-vscode', 'fixture-notes'), notes, { recursive: true });
mkdirSync(join(profile, 'User'), { recursive: true });
// Nothing but the test extension: no update checks, no telemetry, no AI features
writeFileSync(
    join(profile, 'User', 'settings.json'),
    JSON.stringify({ 'update.mode': 'none', 'telemetry.telemetryLevel': 'off', 'extensions.autoCheckUpdates': false, 'extensions.autoUpdate': false, 'chat.disableAIFeatures': true, 'chat.agentHost.enabled': false, 'git.enabled': false }),
);

const xvfb = process.env.CI ? null : await startXvfb();
let code = 1;
try {
    const child = spawn(
        executable,
        [
            notes,
            `--extensionDevelopmentPath=${root}`,
            `--extensionTestsPath=${join(root, 'test-vscode', 'suite.cjs')}`,
            `--user-data-dir=${profile}`,
            `--extensions-dir=${join(scratch, 'extensions')}`,
            '--no-sandbox', '--disable-gpu-sandbox', '--disable-gpu', '--disable-extensions', '--disable-workspace-trust', '--disable-updates',
            '--skip-welcome', '--skip-release-notes',
            ...(xvfb ? ['--ozone-platform=x11'] : []),
        ],
        { env: { ...vscodeEnv(xvfb?.display), AS_NOTES_SMOKE_NOTES: notes, AS_NOTES_SMOKE_RESULTS: results }, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
    );
    // VS Code's own messages are kept for a failure; the suite's lines are the ones to read
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk) => {
            output += chunk;
        });
    }
    const stop = () => {
        try {
            process.kill(-child.pid, 'SIGKILL'); // the whole group: VS Code is many processes
        } catch {
            // already gone
        }
    };
    const timer = setTimeout(() => {
        console.error(`VS Code was not done after ${TEST_TIMEOUT_MS / 1000}s, stopped.`);
        stop();
    }, TEST_TIMEOUT_MS);
    const exit = await new Promise((resolve) => {
        child.on('error', (err) => resolve(err.message));
        child.on('exit', (status, signal) => resolve(status ?? signal));
    });
    clearTimeout(timer);
    stop();

    // A run that passes says so in the results file: an exit code alone would pass a run in which
    // no test was started.
    let tests = [];
    try {
        tests = JSON.parse(readFileSync(results, 'utf-8'));
    } catch {
        // the suite never got as far as writing it
    }
    for (const t of tests) console.log(t.error ? `FAIL  ${t.name}: ${t.error}` : `ok    ${t.name}`);
    const failed = tests.filter((t) => t.error).length;
    console.log(`\n${tests.length - failed} passed, ${failed} failed (VS Code exit: ${exit})`);
    code = exit === 0 && tests.length > 0 && failed === 0 ? 0 : 1;
    if (tests.length === 0) {
        console.error('No test ran.', output.split('\n').slice(-30).join('\n'));
        printLogs(profile);
    }
} finally {
    xvfb?.child.kill('SIGTERM');
    if (process.env.KEEP) console.log(`Kept: ${scratch}`);
    else rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(code);
