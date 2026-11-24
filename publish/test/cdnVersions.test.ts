import { expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// The page's KaTeX stylesheet must be of the version that made its HTML: class names change between versions.
it('published pages load the stylesheet of the KaTeX version that renders them', () => {
    const root = path.resolve(__dirname, '..');
    const installed = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/katex/package.json'), 'utf-8')).version;
    const linked = [...fs.readFileSync(path.join(root, 'src/convert.ts'), 'utf-8').matchAll(/npm\/katex@([\d.]+)\//g)].map((m) => m[1]);
    expect(linked.length).toBeGreaterThan(0);
    expect(new Set(linked), 'update the katex@ address in src/convert.ts with the package').toEqual(new Set([installed]));
});
