import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveBufferIndexer } from '../IndexLiveBuffer.js';
import { LiveIndexQueue } from '../LiveIndexQueue.js';

/**
 * The job that indexes an edited document: what it asks before it writes, and that the rename
 * tracker's gates put it off and never drop it.
 */
const DELAY = 500;

function setup() {
    const queue = new LiveIndexQueue(DELAY);
    const gates = { isRenaming: false, pending: new Set<string>(), hasPendingEdit: (key: string) => gates.pending.has(key) };
    const state = {
        exists: true,
        /** Called while the job waits to hear whether the file exists. */
        duringStat: () => { },
        indexable: true,
        newLink: false,
        indexed: [] as string[],
        refreshed: [] as boolean[],
        errors: [] as unknown[],
    };
    const indexer = new LiveBufferIndexer<{ uri: { toString(): string }; path: string }>({
        queue,
        gates,
        keyOf: (doc) => doc.path,
        fileExists: async () => { state.duringStat(); return state.exists; },
        hasNewCompleteWikilink: () => state.newLink,
        indexBuffer: (doc) => {
            if (!state.indexable) { return false; }
            // From here on the page has the link, as it would in the index.
            state.newLink = false;
            state.indexed.push(doc.path);
            return true;
        },
        onIndexed: (refreshCompletion) => void state.refreshed.push(refreshCompletion),
        onError: (err) => void state.errors.push(err),
    });
    const doc = (path: string) => ({ uri: { toString: () => `file:///notes/${path}` }, path });
    return { queue, gates, state, indexer, doc };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('LiveBufferIndexer', () => {
    it('indexes an edited document once it has been left alone', async () => {
        const { state, indexer, doc } = setup();
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY - 1);
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY - 1);
        expect(state.indexed).toEqual([]);

        await vi.advanceTimersByTimeAsync(1);
        expect(state.indexed).toEqual(['a.md']);
        expect(state.refreshed).toEqual([false]);
    });

    it('says to refresh completion when the text has a link the index did not have', async () => {
        const { state, indexer, doc } = setup();
        state.newLink = true;
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.refreshed).toEqual([true]);
    });

    it('waits for a pending rename check on the document, then indexes it', async () => {
        const { queue, gates, state, indexer, doc } = setup();
        gates.pending.add('file:///notes/a.md');
        indexer.documentChanged(doc('a.md'));
        indexer.documentChanged(doc('b.md'));
        await vi.advanceTimersByTimeAsync(5 * DELAY);
        // The other document is not held up.
        expect(state.indexed).toEqual(['b.md']);

        // The cursor leaves the link, the check finds no rename, the tracker lets go.
        gates.pending.clear();
        queue.release();
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual(['b.md', 'a.md']);
    });

    it('waits for a rename that is being applied, then indexes every document it held', async () => {
        const { queue, gates, state, indexer, doc } = setup();
        gates.isRenaming = true;
        indexer.documentChanged(doc('a.md'));
        indexer.documentChanged(doc('b.md'));
        await vi.advanceTimersByTimeAsync(2 * DELAY);
        expect(state.indexed).toEqual([]);

        gates.isRenaming = false;
        queue.release();
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed.sort()).toEqual(['a.md', 'b.md']);
    });

    it('waits when a rename check begins while it asks whether the file exists', async () => {
        const { queue, gates, state, indexer, doc } = setup();
        state.duringStat = () => { gates.pending.add('file:///notes/a.md'); };
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual([]);

        state.duringStat = () => { };
        gates.pending.clear();
        queue.release();
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual(['a.md']);
    });

    it('indexes nothing for a document whose file is gone', async () => {
        const { state, indexer, doc } = setup();
        state.exists = false;
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual([]);
        expect(state.refreshed).toEqual([]);
    });

    it('indexes nothing when the file is deleted while it asks whether the file exists', async () => {
        const { queue, state, indexer, doc } = setup();
        state.duringStat = () => queue.cancel('a.md');
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual([]);
    });

    it('does not index a held document that was deleted meanwhile', async () => {
        const { queue, gates, state, indexer, doc } = setup();
        gates.isRenaming = true;
        indexer.documentChanged(doc('Dir/a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        queue.cancel('Dir');

        gates.isRenaming = false;
        queue.release();
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual([]);
    });

    it('refreshes nothing for a document the index must not hold', async () => {
        const { state, indexer, doc } = setup();
        state.indexable = false;
        indexer.documentChanged(doc('Secret.enc.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.refreshed).toEqual([]);
    });

    it('reports a job that fails and goes on', async () => {
        const { state, indexer, doc } = setup();
        const failure = new Error('disk');
        state.duringStat = () => { throw failure; };
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.errors).toEqual([failure]);

        state.duringStat = () => { };
        indexer.documentChanged(doc('a.md'));
        await vi.advanceTimersByTimeAsync(DELAY);
        expect(state.indexed).toEqual(['a.md']);
    });
});
