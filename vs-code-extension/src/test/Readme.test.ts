import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * The VS Code Marketplace and Open VSX show `vs-code-extension/README.md`; GitHub shows the
 * `README.md` at the top of the repository. The two once drifted apart for several releases,
 * so the store pages lacked whole features and kept corrected mistakes.
 */
describe('the README the extension stores show', () => {
    it('is the same text as the README at the top of the repository', () => {
        const root = path.resolve(__dirname, '..', '..', '..');
        const repository = fs.readFileSync(path.join(root, 'README.md'), 'utf-8');
        const extension = fs.readFileSync(path.join(root, 'vs-code-extension', 'README.md'), 'utf-8');
        expect(
            extension === repository,
            'vs-code-extension/README.md differs from README.md. Edit README.md, then copy it: cp README.md vs-code-extension/README.md',
        ).toBe(true);
    });
});
