import { createPrivateKey, sign } from 'crypto';
import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A person types or pastes a licence key. The offline check accepts lower case, missing or extra
 * hyphens, spaces and the Crockford misreadings (O for 0, I or L for 1). The server looks the key
 * up by its issued text and an older server answers 404 to any other form, and the extension reads a
 * 404 as "revoked". So any form the offline check accepts must be sent in the form the server
 * knows.
 *
 * Fixed seed and run count. `LICENCE_FUZZ_RUNS` and `LICENCE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.LICENCE_FUZZ_SEED;
    return { numRuns: Number(process.env.LICENCE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const keys = vi.hoisted(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { generateKeyPairSync } = require('crypto') as typeof import('crypto');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    return {
        publicHex: publicKey.export({ type: 'spki', format: 'der' }).toString('hex'),
        privateHex: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex'),
    };
});

const secrets = new Map<string, string>();
vi.mock('vscode', () => ({
    env: { machineId: 'test-machine' },
    version: '1.95.0',
    workspace: { getConfiguration: () => ({ get: (_k: string, d: string) => d }) },
}), { virtual: true });
vi.mock('../SignedLicenceService.js', async () => {
    const actual = await vi.importActual<typeof import('../SignedLicenceService.js')>('../SignedLicenceService.js');
    return { ...actual, verifyLicenceKey: (key: string) => actual.verifyLicenceKeyWithPublicKey(key, keys.publicHex) };
});

import { encode } from '../CrockfordBase32.js';
import { activateLicenceKey } from '../LicenceActivationService.js';


function serverKey(serial: number): string {
    const payload = Buffer.alloc(9);
    payload.writeUInt8(1, 0);
    payload.writeUInt32BE(serial, 1);
    payload.writeUInt32BE(1_790_000_000, 5);
    const signature = sign(null, payload, createPrivateKey({ key: Buffer.from(keys.privateHex, 'hex'), format: 'der', type: 'pkcs8' }));
    return 'ASNO-' + encode(Buffer.concat([payload, signature])).match(/.{1,4}/g)!.join('-');
}

const context = {
    secrets: {
        get: async (k: string) => secrets.get(k),
        store: async (k: string, v: string) => void secrets.set(k, v),
        delete: async (k: string) => void secrets.delete(k),
    },
    extension: { id: 'appsoftwareltd.as-notes' },
} as never;

/** The server as built: a key is known only by its exact upper-cased, trimmed text. */
function serverKnowing(issued: string) {
    return async (_url: unknown, init?: { body?: string }) => {
        const sent = String(JSON.parse(init!.body!).licenceKey).trim().toUpperCase();
        return { ok: sent === issued, status: sent === issued ? 200 : 404 };
    };
}

beforeEach(() => secrets.clear());

describe('activating a typed licence key', () => {
    it('activates the key exactly as issued, and in lower case', async () => {
        await fc.assert(
            fc.asyncProperty(fc.nat({ max: 0xffffffff }), fc.boolean(), async (serial, lower) => {
                const issued = serverKey(serial);
                vi.stubGlobal('fetch', serverKnowing(issued));
                const state = await activateLicenceKey(lower ? issued.toLowerCase() : issued, context);
                expect(state.status).toBe('valid');
            }),
            fuzz(50),
        );
    });

    it('activates a key typed without hyphens or with O for 0, and stores it as issued', async () => {
        await fc.assert(
            fc.asyncProperty(fc.nat({ max: 0xffffffff }), fc.constantFrom('no-hyphens', 'no-hyphens-at-all', 'o-for-zero', 'l-for-one', 'spaces'), async (serial, form) => {
                const issued = serverKey(serial);
                const body = issued.slice(5);
                const typed =
                    form === 'no-hyphens' ? `ASNO-${body.replaceAll('-', '')}` : form === 'no-hyphens-at-all' ? issued.replaceAll('-', '') : form === 'l-for-one' ? `ASNO-${body.replaceAll('1', 'l')}` : form === 'spaces' ? `ASNO-${body.replaceAll('-', ' ')}` : `ASNO-${body.replaceAll('0', 'O')}`;
                fc.pre(typed !== issued);
                vi.stubGlobal('fetch', serverKnowing(issued));
                const state = await activateLicenceKey(typed, context);
                expect(state.status).toBe('valid');
                expect(secrets.get('as-notes.licenceKey')).toBe(issued);
            }),
            fuzz(30),
        );
    });
});
