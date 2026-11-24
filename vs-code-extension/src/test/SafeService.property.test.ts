import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyDraft, base32Decode, computeTotp, createDraft, createSafe, draftToView, fieldTextOf, normalizeAuthenticatorKey, totpConfigFromRaw } from '../SafeService.js';

/**
 * Safe entries and one-time codes. Opening an entry and saving it unchanged loses nothing, an
 * edit changes that field alone, field names may be any text, and no authenticator key a person
 * pastes makes the code computation throw.
 *
 * Fixed seed and run count. `SAFE_FUZZ_RUNS` and `SAFE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.SAFE_FUZZ_SEED;
    return { numRuns: Number(process.env.SAFE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const db = createSafe('Sample', 'sample password');
const name = fc.oneof(fc.constantFrom('Title', 'UserName', 'Password', 'URL', 'Notes', 'otp', 'TOTP Seed', 'constructor', '__proto__', 'toString', 'Custom field'), fc.stringMatching(/^[A-Za-z ]{1,10}$/));
const fields = fc.uniqueArray(fc.tuple(name, fc.string({ maxLength: 12 })), { selector: ([n]) => n, maxLength: 8 });

function entryWith(list: [string, string][]) {
    const entry = db.createEntry(db.getDefaultGroup());
    entry.fields.clear();
    for (const [n, v] of list) entry.fields.set(n, v);
    return entry;
}
const texts = (entry: ReturnType<typeof entryWith>) => [...entry.fields].map(([n, v]) => [n, fieldTextOf(v)]).sort();

describe('an entry opened in the editor', () => {
    it('keeps every field when it is saved unchanged, and shows each one', async () => {
        await fc.assert(
            fc.asyncProperty(fields, async (list) => {
                const entry = entryWith(list);
                const before = texts(entry);
                const draft = createDraft(entry);
                // The webview gets the view as JSON
                const view = JSON.parse(JSON.stringify(draftToView(db, entry, draft)));
                const standard = ['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp'];
                expect(Object.entries(view.customFields).sort()).toEqual(before.filter(([n]) => !standard.includes(n!)));
                await applyDraft(db, entry, draft);
                expect(texts(entry)).toEqual(before);
            }),
            fuzz(500),
        );
    });

    it('changes only the field edited', async () => {
        await fc.assert(
            fc.asyncProperty(fields, name, fc.string({ maxLength: 12 }), async (list, edited, value) => {
                const entry = entryWith(list);
                const draft = createDraft(entry);
                draft.values[edited] = value;
                await applyDraft(db, entry, draft);
                expect(Object.fromEntries(texts(entry))).toEqual(Object.fromEntries([...list, [edited, value]]));
            }),
            fuzz(500),
        );
    });

    it('lists each attachment once, whatever was added, replaced and deleted', async () => {
        const file = fc.constantFrom('a.txt', 'b.txt', '__proto__');
        await fc.assert(
            fc.asyncProperty(fc.uniqueArray(file), fc.array(fc.tuple(fc.constantFrom('add', 'delete'), file), { maxLength: 6 }), async (stored, steps) => {
                const entry = entryWith([]);
                for (const f of stored) entry.binaries.set(f, await db.createBinary(new Uint8Array([1]).buffer));
                const draft = createDraft(entry);
                const expected = new Set(stored);
                for (const [kind, f] of steps) {
                    // As SafeEditorPanel does
                    if (kind === 'add') {
                        draft.addedAttachments[f] = new Uint8Array([2]);
                        draft.removedAttachments = draft.removedAttachments.filter((n) => n !== f);
                        expected.add(f);
                    } else {
                        delete draft.addedAttachments[f];
                        if (!draft.removedAttachments.includes(f)) draft.removedAttachments.push(f);
                        expected.delete(f);
                    }
                    expect(draftToView(db, entry, draft).attachmentNames.sort()).toEqual([...expected].sort());
                }
                await applyDraft(db, entry, draft);
                expect([...entry.binaries.keys()].sort()).toEqual([...expected].sort());
            }),
            fuzz(300),
        );
    });
});

describe('one-time codes', () => {
    const number = fc.oneof(fc.integer({ min: -100, max: 100 }).map(String), fc.constantFrom('', '0', '1e9', '0.5', 'x', 'Infinity', '30;6'));
    const secret = fc.oneof(fc.stringMatching(/^[A-Z2-7]{2,32}=?$/), fc.string({ maxLength: 10 }));

    it('gives a code of the right length, or none, for any key that is accepted', () => {
        fc.assert(
            fc.property(secret, number, number, fc.constantFrom('SHA1', 'sha256', 'SHA512', 'MD5', ''), fc.nat({ max: 4_000_000_000 }), (s, period, digits, algorithm, time) => {
                const uri = `otpauth://totp/Sample?secret=${encodeURIComponent(s)}&period=${period}&digits=${digits}&algorithm=${algorithm}`;
                for (const key of [uri, s]) {
                    const stored = normalizeAuthenticatorKey(key);
                    if (stored === null) continue;
                    const config = totpConfigFromRaw(stored)!;
                    expect(config.period).toBeGreaterThanOrEqual(1);
                    const code = computeTotp(config, time);
                    if (code !== '') expect(code).toMatch(new RegExp(`^\\d{${config.digits}}$`));
                }
            }),
            fuzz(2000),
        );
    });

    it('stays the same for a whole period', () => {
        fc.assert(
            fc.property(fc.stringMatching(/^[A-Z2-7]{16}$/), fc.constantFrom(30, 60), fc.nat({ max: 100_000_000 }), fc.nat({ max: 59 }), (s, period, step, into) => {
                const config = { secretBase32: s, digits: 6, period, algorithm: 'SHA1' as const };
                expect(computeTotp(config, step * period + (into % period))).toBe(computeTotp(config, step * period));
            }),
            fuzz(500),
        );
    });

    it('decodes base32 whatever its case, padding and spaces', () => {
        fc.assert(
            fc.property(fc.uint8Array({ minLength: 1, maxLength: 30 }), fc.boolean(), (bytes, lower) => {
                const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
                let bits = '';
                for (const b of bytes) bits += b.toString(2).padStart(8, '0');
                const text = bits.match(/.{1,5}/g)!.map((c) => alphabet[parseInt(c.padEnd(5, '0'), 2)]).join('');
                const shown = (lower ? text.toLowerCase() : text).match(/.{1,4}/g)!.join(' ') + '==';
                expect(new Uint8Array(base32Decode(shown))).toEqual(bytes);
            }),
            fuzz(500),
        );
    });
});
