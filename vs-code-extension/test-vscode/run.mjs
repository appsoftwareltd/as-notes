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
 * When Xvfb is installed, VS Code runs on a private virtual display (:97), so no window opens
 * on your screen. In CI, run it under xvfb-run.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'as-notes-vscode-'));
const notes = join(scratch, 'notes');
cpSync(join(root, 'test-vscode', 'fixture-notes'), notes, { recursive: true });

// The environment a Claude Code session on NixOS hands down stops Electron from starting.
delete process.env.LD_LIBRARY_PATH;

let xvfb;
if (!process.env.CI && spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error === undefined) {
    xvfb = spawn('Xvfb', [':97', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    process.env.DISPLAY = ':97';
    delete process.env.WAYLAND_DISPLAY;
    await new Promise((r) => setTimeout(r, 500));
}

let code = 1;
try {
    code = await runTests({
        extensionDevelopmentPath: root,
        extensionTestsPath: join(root, 'test-vscode', 'suite.cjs'),
        ...(process.env.VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.VSCODE_EXECUTABLE } : { version: process.env.VSCODE_VERSION ?? 'stable' }),
        launchArgs: [notes, '--disable-extensions', '--disable-workspace-trust', '--user-data-dir', join(scratch, 'profile'), '--extensions-dir', join(scratch, 'extensions'), '--skip-welcome', '--skip-release-notes'],
        extensionTestsEnv: { AS_NOTES_SMOKE_NOTES: notes },
    }).then(() => 0, () => 1);
} finally {
    xvfb?.kill('SIGTERM');
    if (!process.env.KEEP) rmSync(scratch, { recursive: true, force: true });
}
process.exit(code);
