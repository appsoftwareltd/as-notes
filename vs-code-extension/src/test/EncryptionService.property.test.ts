import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decrypt, deriveKey, encrypt, isEncrypted } from '../EncryptionService.js';

/**
 * Encrypted notes: what is encrypted comes back exactly, and a wrong key or any change to the
 * text is an error, never different text.
 *
 * Fixed seed and run count. `ENCRYPTION_FUZZ_RUNS` and `ENCRYPTION_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.ENCRYPTION_FUZZ_SEED;
    return { numRuns: Number(process.env.ENCRYPTION_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const key = deriveKey('sample passphrase');
const other = deriveKey('another passphrase');
const note = fc.oneof(fc.string(), fc.string({ unit: 'grapheme' }), fc.constantFrom('', 'ASNOTES_ENC_V1:', '# Title\r\n\r\ntext\n'));

describe('encryption', () => {
    it('gives back exactly what was encrypted', () => {
        fc.assert(
            fc.property(note, fc.constantFrom('', '\n', '\r\n', ' '), (text, tail) => {
                const encrypted = encrypt(text, '', key);
                expect(isEncrypted(encrypted)).toBe(true);
                expect(encrypted).not.toContain('\n');
                // An editor may add a line break at the end of the file
                expect(decrypt(encrypted + tail, '', key)).toBe(text);
            }),
            fuzz(1000),
        );
    });

    it('never encrypts the same text the same way twice', () => {
        fc.assert(
            fc.property(note, (text) => {
                expect(encrypt(text, '', key)).not.toBe(encrypt(text, '', key));
            }),
            fuzz(300),
        );
    });

    it('refuses another key, and any character changed, dropped or added', () => {
        fc.assert(
            fc.property(note, fc.nat(), fc.constantFrom('change', 'drop', 'add'), (text, at, how) => {
                const encrypted = encrypt(text, '', key);
                expect(() => decrypt(encrypted, '', other)).toThrow();
                const start = 'ASNOTES_ENC_V1:'.length;
                // The last character may carry spare bits that decoding drops: leave it alone
                const i = start + (at % (encrypted.length - start - 1));
                const c = encrypted[i] === 'A' ? 'B' : 'A';
                const changed = encrypted.slice(0, i) + (how === 'drop' ? '' : how === 'add' ? c + encrypted[i] : c) + encrypted.slice(i + 1);
                let result: string | null = null;
                try { result = decrypt(changed, '', key); } catch { /* refused, as it must be */ }
                expect(result).toBeNull();
            }),
            fuzz(1000),
        );
    });
});
