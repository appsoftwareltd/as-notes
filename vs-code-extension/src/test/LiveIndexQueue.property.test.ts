import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveIndexQueue } from '../LiveIndexQueue.js';

/**
 * The queue that re-indexes edited files. Against a simple model, over any order of edits,
 * cancels and time passing: a file's job runs once, `delayMs` after its last edit, unless the
 * file or a folder over it was cancelled since; and a job that awaits learns of a cancel.
 *
 * Fixed seed and run count. `LIVEINDEX_FUZZ_RUNS` and `LIVEINDEX_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.LIVEINDEX_FUZZ_SEED;
    return { numRuns: Number(process.env.LIVEINDEX_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const DELAY = 500;
const AWAIT = 40;
const FILES = ['a.md', 'b.md', 'Notes/a.md', 'Notes/Deep/b.md', 'Notes2/a.md'];
const FOLDERS = ['Notes', 'Notes/Deep', 'Note'];

const step = fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('edit' as const), key: fc.constantFrom(...FILES) }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('cancel' as const), key: fc.constantFrom(...FILES, ...FOLDERS) }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('wait' as const), ms: fc.integer({ min: 1, max: 700 }) }) },
    { weight: 1, arbitrary: fc.constant({ kind: 'dispose' as const }) },
);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('LiveIndexQueue', () => {
    it('runs each file\'s job once after its last edit, unless it was cancelled', async () => {
        await fc.assert(
            fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 40 }), async (steps) => {
                const queue = new LiveIndexQueue(DELAY);
                let now = 0;
                let edits = 0;
                const written: string[] = [];
                // The model: what is due when, and what has started and may still be cancelled
                let pending: { key: string; id: number; startsAt: number }[] = [];
                const expected: string[] = [];
                const advance = async (ms: number) => {
                    await vi.advanceTimersByTimeAsync(ms);
                    now += ms;
                    for (const job of pending.filter((j) => j.startsAt + AWAIT <= now).sort((x, y) => x.startsAt - y.startsAt || x.id - y.id)) expected.push(`${job.key}#${job.id}`);
                    pending = pending.filter((j) => j.startsAt + AWAIT > now);
                };
                for (const s of steps) {
                    if (s.kind === 'edit') {
                        const id = ++edits;
                        // Replaces a job still waiting, not one that has started
                        pending = pending.filter((j) => j.key !== s.key || j.startsAt <= now);
                        pending.push({ key: s.key, id, startsAt: now + DELAY });
                        queue.schedule(s.key, async (isCancelled) => {
                            await new Promise((r) => setTimeout(r, AWAIT));
                            if (!isCancelled()) written.push(`${s.key}#${id}`);
                        });
                    } else if (s.kind === 'cancel') {
                        pending = pending.filter((j) => j.key !== s.key && !j.key.startsWith(`${s.key}/`));
                        queue.cancel(s.key);
                    } else if (s.kind === 'dispose') {
                        pending = [];
                        queue.dispose();
                    } else {
                        await advance(s.ms);
                    }
                }
                await advance(DELAY + AWAIT);
                expect(written.sort()).toEqual(expected.sort());
            }),
            fuzz(400),
        );
    });

    it('goes on after a job that fails', async () => {
        const queue = new LiveIndexQueue(DELAY);
        const ran: string[] = [];
        queue.schedule('a.md', async () => { ran.push('a'); await Promise.reject(new Error('disk')).catch(() => undefined); });
        queue.schedule('b.md', () => { ran.push('b'); });
        await vi.advanceTimersByTimeAsync(DELAY);
        queue.schedule('a.md', () => { ran.push('a again'); });
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(ran).toEqual(['a', 'b', 'a again']);
    });
});
