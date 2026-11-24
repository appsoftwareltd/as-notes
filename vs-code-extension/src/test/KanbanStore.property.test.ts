import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * Kanban cards on disk. A card written and read back is the same card, whatever is typed into
 * it. And operations that arrive together (a drag, an edit, a delete, the reload a file watcher
 * asks for) end with every card in one lane, as the last request left it: fast-check's scheduler
 * decides the order in which the file system answers.
 *
 * Fixed seed and run count. `KANBAN_FUZZ_RUNS` and `KANBAN_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.KANBAN_FUZZ_SEED;
    return { numRuns: Number(process.env.KANBAN_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

/** A file system in memory, whose every answer waits for the scheduler. */
const disk = vi.hoisted(() => ({
    files: new Map<string, string>(),
    wait: async (): Promise<void> => undefined,
}));

vi.mock('vscode', () => {
    const under = (dir: string) => [...disk.files.keys()].filter((f) => f.startsWith(`${dir}/`));
    const step = async <T>(run: () => T): Promise<T> => { await disk.wait(); return run(); };
    return {
        Uri: { joinPath: (base: { path: string }, ...parts: string[]) => ({ path: [base.path, ...parts].filter(Boolean).join('/') }) },
        FileType: { File: 1, Directory: 2 },
        EventEmitter: class { event = () => ({ dispose() { } }); fire() { } dispose() { } },
        workspace: {
            fs: {
                readFile: (u: { path: string }) => step(() => {
                    const text = disk.files.get(u.path);
                    if (text === undefined) { throw new Error('ENOENT'); }
                    return new TextEncoder().encode(text);
                }),
                writeFile: (u: { path: string }, bytes: Uint8Array) => step(() => void disk.files.set(u.path, new TextDecoder().decode(bytes))),
                createDirectory: () => step(() => undefined),
                delete: (u: { path: string }) => step(() => {
                    const gone = disk.files.has(u.path) ? [u.path] : under(u.path);
                    if (gone.length === 0) { throw new Error('ENOENT'); }
                    gone.forEach((f) => disk.files.delete(f));
                }),
                readDirectory: (u: { path: string }) => step(() => {
                    const names = new Map<string, number>();
                    for (const f of under(u.path)) {
                        const rest = f.slice(u.path.length + 1).split('/');
                        names.set(rest[0]!, rest.length > 1 ? 2 : 1);
                    }
                    return [...names];
                }),
            },
        },
    };
});

import { KanbanStore } from '../KanbanStore.js';
import { KanbanBoardConfigStore } from '../KanbanBoardConfigStore.js';
import { isReservedLane, slugifyBoard } from '../KanbanTypes.js';
import type { Card } from '../KanbanTypes.js';

const typed = fc.oneof(
    fc.string({ maxLength: 30 }),
    fc.string({ unit: 'grapheme', maxLength: 20 }),
    fc.array(fc.constantFrom('---', '--- ', ' ---', '## entry 2026-01-02 x', 'key: value', '- item', '# not a comment', '"quoted', "it's", '|', '>', 'true', '1', '', '  indented', '\t', '...'), { maxLength: 5 }).map((l) => l.join('\n')),
);
// YAML has no way to write these, and no one can type them
const writable = typed.map((s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f﻿￾￿]/g, '').replace(/\r/g, '').replace(/[\ud800-\udfff]/g, ''));
const day = fc.integer({ min: 10, max: 28 }).map((d) => `2026-05-${d}`);

/** Let what was asked for start, and one of its answers come. */
async function letOneAnswer(s: fc.Scheduler): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    if (s.count() > 0) { await s.waitOne(); }
    await new Promise((resolve) => setImmediate(resolve));
}

describe('a card file', () => {
    it('reads back as the card that was written, with the same body', () => {
        fc.assert(
            fc.property(
                fc.record({ title: writable, description: writable, assignee: writable, labels: fc.array(writable.filter(Boolean), { maxLength: 3 }), due: fc.option(day, { nil: undefined }), priority: fc.constantFrom('critical', 'high', 'medium', 'low', undefined), waiting: fc.boolean(), order: fc.option(fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => n + 0), { nil: undefined }) }),
                fc.array(fc.constantFrom('## entry 2026-01-02 Note', 'Text', '---', '', '- item'), { maxLength: 6 }),
                (v, body) => {
                    const card = { id: 'card_x', title: v.title, lane: 'todo', created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', description: v.description, assignee: v.assignee || undefined, labels: v.labels.length ? v.labels : undefined, dueDate: v.due, priority: v.priority, waiting: v.waiting || undefined, sortOrder: v.order } as Card;
                    const text = KanbanStore.serialise(card, body.join('\n'));
                    const read = KanbanStore.deserialise(text);
                    expect(read).toMatchObject({ title: card.title, description: card.description });
                    expect([read!.assignee, read!.labels, read!.dueDate, read!.priority, read!.waiting, read!.sortOrder]).toEqual([card.assignee, card.labels, card.dueDate, card.priority, card.waiting, card.sortOrder]);
                    expect(KanbanStore.extractMarkdownBody(text)).toBe(body.join('\n'));
                },
            ),
            fuzz(2000),
        );
    });
});

const ids = ['card_a', 'card_b'];
const lanes = ['todo', 'doing', 'done'];
const request = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('move' as const), id: fc.constantFrom(...ids), lane: fc.constantFrom(...lanes) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('edit' as const), id: fc.constantFrom(...ids), text: fc.stringMatching(/^[a-z]{1,4}$/) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('delete' as const), id: fc.constantFrom(...ids) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('reload' as const) }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('pause' as const) }) },
);

describe('operations that arrive together', () => {
    it('leave each card in one lane, as the last request for it asked', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(request, { minLength: 1, maxLength: 10 }), async (s, requests) => {
                disk.files.clear();
                disk.wait = async () => undefined;
                const store = new KanbanStore({ path: 'kanban' } as never);
                for (const id of ids) disk.files.set(`kanban/board/todo/${id}.md`, KanbanStore.serialise({ id, title: id, lane: 'todo', created: 'c', updated: 'u', description: '' } as Card, 'Body text.'));
                await store.selectBoard('board');

                const expected = new Map(ids.map((id) => [id, { lane: 'todo', description: '' }] as const));
                disk.wait = () => s.schedule(Promise.resolve());
                const started: Promise<unknown>[] = [];
                for (const r of requests) {
                    // As the panel handles a message: find the card now, change it, ask for a write
                    if (r.kind === 'pause') { await letOneAnswer(s); continue; }
                    if (r.kind === 'reload') { started.push(store.reload()); continue; }
                    const card = store.get(r.id);
                    const want = expected.get(r.id);
                    // A card is missing from the board only when it was deleted
                    expect(card !== undefined).toBe(want !== undefined);
                    if (!card || !want) { continue; }
                    if (r.kind === 'move') {
                        expected.set(r.id, { ...want, lane: r.lane });
                        started.push(store.moveCardToLane(r.id, r.lane));
                    } else if (r.kind === 'edit') {
                        expected.set(r.id, { ...want, description: r.text });
                        card.description = r.text;
                        started.push(store.save(card));
                    } else {
                        expected.delete(r.id);
                        started.push(store.delete(r.id));
                    }
                }
                await s.waitFor(Promise.all(started));

                const onDisk = () => [...disk.files.keys()].map((f) => f.slice('kanban/board/'.length)).sort();
                expect(onDisk()).toEqual([...expected].map(([id, { lane }]) => `${lane}/${id}.md`).sort());
                for (const [id, { lane, description }] of expected) {
                    expect(store.get(id)).toMatchObject({ lane, description });
                    const text = disk.files.get(`kanban/board/${lane}/${id}.md`)!;
                    expect(KanbanStore.deserialise(text)!.description).toBe(description);
                    expect(KanbanStore.extractMarkdownBody(text)).toBe('Body text.');
                }
            }),
            fuzz(3000),
        );
    });
});

describe('creating a board', () => {
    it('never takes the place of a board that exists, and needs a name with letters or digits', async () => {
        disk.wait = async () => undefined;
        await fc.assert(
            fc.asyncProperty(fc.array(fc.constantFrom('Team Plan', 'team plan', 'Team-Plan!', 'Other', '日本', '!!'), { minLength: 1, maxLength: 5 }), async (names) => {
                disk.files.clear();
                const boards = new KanbanBoardConfigStore({ path: 'kanban' } as never);
                for (const name of names) {
                    const slug = slugifyBoard(name);
                    const before = disk.files.get(`kanban/${slug}/board.yaml`);
                    const created = await boards.createBoard(name).then(() => true, () => false);
                    expect(created).toBe(slug !== '' && before === undefined);
                    if (before !== undefined) { expect(disk.files.get(`kanban/${slug}/board.yaml`)).toBe(before); }
                }
            }),
            fuzz(200),
        );
    });

    it('keeps the assets folder and the archive out of the lane names', () => {
        expect(isReservedLane('assets')).toBe(true);
        expect(isReservedLane('archive')).toBe(true);
        expect(isReservedLane('todo')).toBe(false);
    });
});
