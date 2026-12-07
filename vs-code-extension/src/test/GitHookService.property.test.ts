import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensurePreCommitHook } from '../GitHookService.js';
import { ENCRYPTION_MARKER } from '../EncryptionService.js';

/**
 * The pre-commit guard, run by git itself in repositories made for the test in the temporary
 * folder. A commit passes exactly when every `.enc.md` file it holds is encrypted in what is
 * staged, whatever the file in the working folder now holds, however the name is cased, and
 * whether the file was added, changed or renamed into place.
 *
 * Fixed seed and run count. `GITHOOK_FUZZ_RUNS` and `GITHOOK_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.GITHOOK_FUZZ_SEED;
    return { numRuns: Number(process.env.GITHOOK_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

let base: string;
let count = 0;

/** Git, kept inside `cwd`: no configuration of the person's, and no repository above it. */
function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.test', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: base, GIT_DIR: undefined, GIT_WORK_TREE: undefined },
    });
}

function newRepository(): string {
    const repo = path.join(base, `repo-${count++}`);
    fs.mkdirSync(repo);
    git(repo, 'init', '--quiet');
    // The commands below must never reach a repository other than this one.
    expect(fs.realpathSync(git(repo, 'rev-parse', '--show-toplevel').trim())).toBe(fs.realpathSync(repo));
    return repo;
}

function commits(repo: string): boolean {
    try {
        git(repo, 'commit', '--quiet', '-m', 'sample');
        return true;
    } catch (err) {
        // Git sends what a hook prints to its own stderr.
        const { stdout, stderr } = err as { stdout?: string; stderr?: string };
        expect(`${stdout}${stderr}`).toContain('AS Notes: commit blocked');
        return false;
    }
}

function write(repo: string, name: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
}

beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-hook-'));
});

afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
});

const CIPHER = `${ENCRYPTION_MARKER}c2FtcGxl`;
const content = fc.constantFrom(
    { text: CIPHER, encrypted: true },
    { text: `${CIPHER}\n`, encrypted: true },
    { text: `﻿${CIPHER}\r\n`, encrypted: true },
    { text: '# A secret\n\nplain text\n', encrypted: false },
    { text: `plain first\n${CIPHER}\n`, encrypted: false },
    { text: '', encrypted: false },
);
const folder = fc.constantFrom('', 'notes/', 'my notes/deep/');
const stem = fc.constantFrom('secret', 'Two words', 'Café', 'a$b', "it's");
const ext = fc.constantFrom('.enc.md', '.ENC.md', '.Enc.MD', '.md', '.enc.txt');

const staged = fc.record({
    name: fc.tuple(folder, stem, ext).map(([f, s, e]) => `${f}${s}${e}`),
    content,
    /** What the working file holds at commit time: the staged text, other text, or no file. */
    working: fc.option(content, { nil: undefined }),
    removeWorkingFile: fc.boolean(),
    /** Staged as a rename of a file committed before under another name. */
    renamedFrom: fc.option(fc.constantFrom('before.md', 'old/before.enc.md'), { nil: undefined }),
});

describe('the pre-commit guard in a git repository', () => {
    it('lets a commit through exactly when every staged .enc.md blob is encrypted', () => {
        fc.assert(
            fc.property(fc.uniqueArray(staged, { minLength: 1, maxLength: 3, selector: (s) => s.name.toLowerCase() }), (files) => {
                const repo = newRepository();
                // Committed before the guard is there: a rename has something to start from.
                for (const f of files) {
                    if (f.renamedFrom) { write(repo, `${files.indexOf(f)}-${f.renamedFrom}`, f.content.text); }
                }
                write(repo, 'README.md', 'sample');
                git(repo, 'add', '-A');
                git(repo, 'commit', '--quiet', '-m', 'start');

                expect(ensurePreCommitHook(repo)).toBe('created');

                for (const f of files) {
                    if (f.renamedFrom) {
                        fs.mkdirSync(path.dirname(path.join(repo, f.name)), { recursive: true });
                        git(repo, 'mv', `${files.indexOf(f)}-${f.renamedFrom}`, f.name);
                    } else {
                        write(repo, f.name, f.content.text);
                        git(repo, 'add', '--', f.name);
                    }
                }
                // The working folder moves on after staging: encrypted, decrypted or deleted.
                for (const f of files) {
                    if (f.working) { write(repo, f.name, f.working.text); }
                    else if (f.removeWorkingFile) { fs.rmSync(path.join(repo, f.name)); }
                }

                const allowed = files.every((f) => !f.name.toLowerCase().endsWith('.enc.md') || f.content.encrypted);
                expect(commits(repo)).toBe(allowed);
                fs.rmSync(repo, { recursive: true, force: true });
            }),
            fuzz(40),
        );
    }, 120_000);

    it('guards a linked worktree, whose .git is a file', () => {
        const repo = newRepository();
        write(repo, 'README.md', 'sample');
        git(repo, 'add', '-A');
        git(repo, 'commit', '--quiet', '-m', 'start');
        const worktree = path.join(base, `worktree-${count++}`);
        git(repo, 'worktree', 'add', '--quiet', '-b', 'side', worktree);

        expect(ensurePreCommitHook(worktree)).toBe('created');
        expect(ensurePreCommitHook(repo)).toBe('exists');

        write(worktree, 'secret.enc.md', 'plain text\n');
        git(worktree, 'add', '-A');
        expect(commits(worktree)).toBe(false);
    });
});
