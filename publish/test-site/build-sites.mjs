#!/usr/bin/env node
/**
 * Publish the docs and the blog (docs-src/) with this checkout's publisher (dist/convert.js,
 * from `npm run build`) into test-site/out/docs and test-site/out/blog, for the site tests.
 * The published package on npm is not used: the tests check the code in this repository.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
for (const site of ['docs', 'blog']) {
    const out = join(here, 'out', site);
    rmSync(out, { recursive: true, force: true });
    const run = spawnSync('node', [join(here, '..', 'dist', 'convert.js'), '--config', join(repo, 'docs-src', `asnotes-publish.${site}.json`), '--output', out], { stdio: ['ignore', 'ignore', 'inherit'] });
    if (run.status !== 0) process.exit(run.status ?? 1);
    console.log(`published ${site} to ${out}`);
}
