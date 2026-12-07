import { execFileSync } from 'child_process';
import * as path from 'path';

/**
 * Many tests run the publisher as a person does, from `dist/convert.js`. Build it before any
 * test starts, so they test the source as it is now and never the build of an earlier run.
 */
export default function buildBeforeTests(): void {
    execFileSync('node', ['build.mjs'], { cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'ignore', 'inherit'] });
}
