import { createPrivateKey, generateKeyPairSync, sign } from 'crypto';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../CrockfordBase32.js';
import { verifyLicenceKeyWithPublicKey } from '../SignedLicenceService.js';

/**
 * The extension checks a licence key offline with the Ed25519 public key, then asks the server
 * whether it has been revoked. Keys the server signs must verify here, nothing else may, and a
 * key a person types in a form the offline check accepts must be accepted by the server too,
 * or the extension reads the server's 404 as "revoked".
 *
 * Rules the code breaks are kept as `it.fails`, with the counterexample in the comment. The
 * same verifier, with the same faults, is on the server (as-notes-corporate,
 * signed-licence.property.test.ts).
 *
 * Fixed seed and run count. `LICENCE_FUZZ_RUNS` and `LICENCE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.LICENCE_FUZZ_SEED;
    return { numRuns: Number(process.env.LICENCE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC_HEX = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
const PRIVATE_HEX = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');

/** A key in the server's format (as-notes-corporate src/lib/server/licence/signed-licence.ts). */
function serverKey(productId: number, serial: number, timestamp: number): string {
    const payload = Buffer.alloc(9);
    payload.writeUInt8(productId, 0);
    payload.writeUInt32BE(serial, 1);
    payload.writeUInt32BE(timestamp, 5);
    const signature = sign(null, payload, createPrivateKey({ key: Buffer.from(PRIVATE_HEX, 'hex'), format: 'der', type: 'pkcs8' }));
    return 'ASNO-' + encode(Buffer.concat([payload, signature])).match(/.{1,4}/g)!.join('-');
}

const key = fc.record({ product: fc.constantFrom(1, 2), serial: fc.nat({ max: 0xffffffff }), timestamp: fc.integer({ min: 1_600_000_000, max: 2_000_000_000 }) });

describe('Crockford Base32', () => {
    it('decodes what it encodes', () => {
        fc.assert(
            fc.property(fc.uint8Array({ maxLength: 96 }), (bytes) => {
                expect(decode(encode(bytes))).toEqual(bytes);
            }),
            fuzz(2000),
        );
    });
});

describe('offline licence verification', () => {
    it('accepts every key the server signs, with its product, serial and date', () => {
        fc.assert(
            fc.property(key, ({ product, serial, timestamp }) => {
                expect(verifyLicenceKeyWithPublicKey(serverKey(product, serial, timestamp), PUBLIC_HEX)).toEqual({
                    valid: true,
                    product: product === 1 ? 'pro_editor' : 'pro_ai_sync',
                    serial,
                    issuedAt: new Date(timestamp * 1000),
                });
            }),
            fuzz(300),
        );
    });

    it('refuses a key with any character but the last changed', () => {
        fc.assert(
            fc.property(key, fc.nat(), fc.integer({ min: 1, max: 31 }), ({ product, serial, timestamp }, at, shift) => {
                const body = serverKey(product, serial, timestamp).slice(5).replaceAll('-', '');
                const i = at % (body.length - 1);
                const changed = body.slice(0, i) + ALPHABET[(ALPHABET.indexOf(body[i]!) + shift) % 32] + body.slice(i + 1);
                expect(verifyLicenceKeyWithPublicKey(`ASNO-${changed}`, PUBLIC_HEX)).toEqual({ valid: false });
            }),
            fuzz(300),
        );
    });

    it('never throws, whatever is typed', () => {
        fc.assert(
            fc.property(fc.oneof(fc.string(), fc.string().map((s) => `ASNO-${s}`)), (typed) => {
                expect(() => verifyLicenceKeyWithPublicKey(typed, PUBLIC_HEX)).not.toThrow();
            }),
            fuzz(1000),
        );
    });

    // Bug: only "at least 73 bytes" is checked, so a genuine key with characters added to its end
    // still verifies offline. Counterexample: any key + "-0000".
    it.fails('refuses a genuine key with characters added to its end', () => {
        fc.assert(
            fc.property(key, fc.string({ minLength: 1, maxLength: 8, unit: fc.constantFrom(...ALPHABET) }), ({ product, serial, timestamp }, extra) => {
                expect(verifyLicenceKeyWithPublicKey(`${serverKey(product, serial, timestamp)}-${extra}`, PUBLIC_HEX)).toEqual({ valid: false });
            }),
            fuzz(100),
        );
    });
});
