import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * Kanban cards on disk. A card written and read back is the same card, whatever is typed into
 * it, and whatever a hand-written card file holds is read as the types the board expects. And
 * operations that arrive together (a drag, an edit, a delete, a lane or board rename, the reload
 * a file watcher asks for, and another program writing, moving and deleting card files) end with
 * every card in one file, holding what was written last: fast-check's scheduler decides the
 * order in which the file system answers.
 *
 * Fixed seed and run count. `KANBAN_FUZZ_RUNS` and `KANBAN_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.KANBAN_FUZZ_SEED;
    return { numRuns: Number(process.env.KANBAN_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

vi.mock('vscode', async () => (await import('./KanbanFakeDisk.js')).vscodeFake);

import { disk, KANBAN } from './KanbanFakeDisk.js';
import { KanbanStore } from '../KanbanStore.js';
import { KanbanBoardConfigStore } from '../KanbanBoardConfigStore.js';
import { isReservedLane, slugifyBoard } from '../KanbanTypes.js';
import type { Card, Priority } from '../KanbanTypes.js';

const typed = fc.oneof(
    fc.string({ maxLength: 30 }),
    fc.string({ unit: 'grapheme', maxLength: 20 }),
    fc.array(fc.constantFrom('---', '--- ', ' ---', '## entry 2026-01-02 x', 'key: value', '- item', '# not a comment', '"quoted', "it's", '|', '>', 'true', '1', '', '  indented', '\t', '...'), { maxLength: 5 }).map((l) => l.join('\n')),
);
// YAML has no way to write these, and no one can type them
const writable = typed.map((s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f﻿￾￿]/g, '').replace(/\r/g, '').replace(/[\ud800-\udfff]/g, ''));
const day = fc.integer({ min: 10, max: 28 }).map((d) => `2026-05-${d}`);
const priority = fc.constantFrom<Priority | undefined>('p1', 'p2', 'p3', 'p4', 'p5', 'none', undefined);
const eol = fc.constantFrom<'\n' | '\r\n'>('\n', '\r\n');

/** Let what was asked for start, and one of its answers come. */
async function letOneAnswer(s: fc.Scheduler): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    if (s.count() > 0) { await s.waitOne(); }
    await new Promise((resolve) => setImmediate(resolve));
}

describe('a card file', () => {
    it('reads back as the card that was written, with the same body and line endings', () => {
        fc.assert(
            fc.property(
                fc.record({ title: writable, description: writable, assignee: writable, labels: fc.array(writable.filter(Boolean), { maxLength: 3 }), due: fc.option(day, { nil: undefined }), priority, waiting: fc.boolean(), order: fc.option(fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => n + 0), { nil: undefined }) }),
                // A body's lines end as its writer left them, and need not all end the same way
                fc.array(fc.tuple(fc.constantFrom('## entry 2026-01-02 Note', 'Text', '---', '', '- item'), fc.constantFrom('\n', '\r\n')), { maxLength: 6 }).map((lines) => lines.map(([line, end]) => line + end).join('')),
                eol,
                (v, body, frontMatterEol) => {
                    const card = { id: 'card_x', title: v.title, lane: 'todo', created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', description: v.description, assignee: v.assignee || undefined, labels: v.labels.length ? v.labels : undefined, dueDate: v.due, priority: v.priority, waiting: v.waiting || undefined, sortOrder: v.order } as Card;
                    const text = KanbanStore.serialise(card, body, frontMatterEol);
                    const read = KanbanStore.deserialise(text);
                    expect(read).toMatchObject({ title: card.title, description: card.description });
                    // "none" is how the dialog says no priority: the file leaves it out
                    expect([read!.assignee, read!.labels, read!.dueDate, read!.priority, read!.waiting, read!.sortOrder]).toEqual([card.assignee, card.labels, card.dueDate, card.priority === 'none' ? undefined : card.priority, card.waiting, card.sortOrder]);
                    expect(KanbanStore.extractMarkdownBody(text)).toBe(body);
                    // Written again with what was read, the file is the same, byte for byte
                    expect(KanbanStore.serialise({ ...read!, id: card.id, lane: card.lane }, KanbanStore.extractMarkdownBody(text), frontMatterEol)).toBe(text);
                },
            ),
            fuzz(2000),
        );
    });

    const yamlValue = fc.oneof(
        fc.string({ maxLength: 12 }).map((s) => s.replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/g, '')),
        fc.constantFrom('<textarea>', '2026-01-05', '../../Notes.md', 'plan.pdf', 'p1', ''),
        fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.boolean(), fc.constant(null),
    );
    const yamlAny = fc.oneof({ maxDepth: 2 }, yamlValue, fc.array(yamlValue, { maxLength: 3 }), fc.dictionary(fc.constantFrom('filename', 'added', 'addedBy', 'x'), yamlValue, { maxKeys: 3 }), fc.array(fc.dictionary(fc.constantFrom('filename', 'added', 'addedBy'), yamlValue, { maxKeys: 3 }), { maxLength: 3 }));
    const isText = (v: unknown) => typeof v === 'string';
    const textOrNone = (v: unknown) => v === undefined || (typeof v === 'string' && v !== '');

    it('gives every field the type the board expects, whatever the file holds', async () => {
        const { stringify } = await import('yaml');
        fc.assert(
            fc.property(fc.dictionary(fc.constantFrom('title', 'created', 'updated', 'description', 'priority', 'assignee', 'labels', 'dueDate', 'sortOrder', 'slug', 'waiting', 'assets', 'other'), yamlAny), (data) => {
                const card = KanbanStore.deserialise(`---\n${stringify(data)}---\nBody.\n`);
                if (typeof data.title !== 'string') { expect(card).toBeNull(); return; }
                expect(card).not.toBeNull();
                const c = card!;
                expect([c.title, c.created, c.updated, c.description].every(isText)).toBe(true);
                expect([c.priority, c.assignee, c.dueDate].every(textOrNone)).toBe(true);
                expect(c.slug === undefined || isText(c.slug)).toBe(true);
                expect(c.labels === undefined || (c.labels.length > 0 && c.labels.every((l) => isText(l) && l !== ''))).toBe(true);
                expect(c.sortOrder === undefined || Number.isFinite(c.sortOrder)).toBe(true);
                expect(c.waiting === undefined || c.waiting === true).toBe(true);
                for (const asset of c.assets ?? []) {
                    expect(KanbanStore.isPlainFileName(asset.filename)).toBe(true);
                    expect(isText(asset.added) && (asset.addedBy === undefined || isText(asset.addedBy))).toBe(true);
                }
                expect(c.assets === undefined || c.assets.length > 0).toBe(true);
                // What was read can be written and read again as the same card
                expect(KanbanStore.deserialise(KanbanStore.serialise(c, ''))).toEqual({ ...c, parsedEntries: undefined });
            }),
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

const sampleCard = (id: string): string => KanbanStore.serialise({ id, title: id, lane: 'todo', created: 'c', updated: 'u', description: '' } as Card, 'Body text.');

describe('operations that arrive together', () => {
    it('leave each card in one lane, as the last request for it asked', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(request, { minLength: 1, maxLength: 10 }), async (s, requests) => {
                disk.reset();
                const store = new KanbanStore(KANBAN as never);
                for (const id of ids) disk.put(`kanban/board/todo/${id}.md`, sampleCard(id));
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

    /**
     * The same, with the disk changing under the store: another program rewrites a card file
     * (a new title, a line added to the body), moves it to another lane or deletes it; card files
     * cannot be read for a while; lanes and the board are renamed; attachments come and go.
     *
     *   R-KANBAN-1  One file for each card, whatever moved it.
     *   R-KANBAN-2  What another program wrote into a card file is there at the end: the board
     *               never writes what it read earlier over it. A card deleted outside stays deleted.
     *   R-KANBAN-3  What the person changed on the board is in the file, unless they were told
     *               it was not saved.
     *
     * Another program writes only while the store is not between reading a card file and
     * writing it: no lock is shared with other programs (spec/kanban-card, bugs/).
     */
    const outsideRequest = fc.oneof(
        { weight: 4, arbitrary: request },
        { weight: 3, arbitrary: fc.record({ kind: fc.constant('outsideEdit' as const), id: fc.constantFrom(...ids) }) },
        { weight: 2, arbitrary: fc.record({ kind: fc.constant('outsideMove' as const), id: fc.constantFrom(...ids), lane: fc.constantFrom('todo', 'done', 'archive') }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('outsideDelete' as const), id: fc.constantFrom(...ids) }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('renameLane' as const) }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('renameBoard' as const) }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('select' as const) }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('addAsset' as const), id: fc.constantFrom(...ids), file: fc.constantFrom('plan.pdf', 'photo.png') }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('removeAsset' as const), id: fc.constantFrom(...ids), file: fc.constantFrom('plan.pdf', 'photo.png') }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('readsFail' as const), fail: fc.boolean() }) },
    );

    it('keep what another program wrote into the card files, in one file for each card', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(outsideRequest, { minLength: 1, maxLength: 14 }), async (s, requests) => {
                disk.reset();
                const store = new KanbanStore(KANBAN as never);
                const boards = new KanbanBoardConfigStore(KANBAN as never);
                for (const id of ids) disk.put(`kanban/board/todo/${id}.md`, sampleCard(id));
                for (const lane of lanes) disk.dirs.add(`kanban/board/${lane}`);
                disk.put('kanban/board/board.yaml', 'name: Board\nlanes:\n  - todo\n  - doing\n  - done\n');
                disk.put('inbox/plan.pdf', 'A plan.');
                disk.put('inbox/photo.png', 'A photo.');
                await store.selectBoard('board');
                await boards.selectBoard('board');

                const fileOf = (id: string) => [...disk.files.keys()].filter((f) => f.endsWith(`/${id}.md`) && !f.includes('/assets/'));
                /** Whether another program may write now: not between the store's read of a card and its write. */
                const quiet = () => disk.waiting === null || disk.waiting.operation === 'read' || disk.waiting.operation === 'list';
                const outside = new Map(ids.map((id) => [id, { title: id, body: 'Body text.' }] as const));
                const requested = new Map(ids.map((id) => [id, ['']] as const));
                const refused = new Set<string>();
                const gone = new Set<string>();
                let slug = 'board';
                let middle = 'doing';
                let renaming = false;
                let n = 0;
                disk.wait = () => s.schedule(Promise.resolve());
                const started: Promise<unknown>[] = [];
                const told = (id: string, change: Promise<unknown>) => started.push(change.catch(() => void refused.add(id)));

                for (const r of requests) {
                    if (r.kind === 'pause') { await letOneAnswer(s); continue; }
                    if (r.kind === 'reload') { started.push(store.reload()); continue; }
                    if (r.kind === 'select') { started.push(store.selectBoard(slug)); continue; }
                    if (r.kind === 'readsFail') { disk.fails = (operation, path) => r.fail && operation === 'read' && path.endsWith('.md'); continue; }
                    if (r.kind === 'renameLane') {
                        // The board offers a lane's new name once it is renamed
                        if (renaming) { continue; }
                        renaming = true;
                        const to = middle === 'doing' ? 'review' : 'doing';
                        started.push(store.renameLane(middle, to).then(() => { middle = to; renaming = false; }));
                        continue;
                    }
                    if (r.kind === 'renameBoard') {
                        // As the command does: rename the folder, then select the board by its new name
                        const from = slug;
                        slug = slug === 'board' ? 'board-two' : 'board';
                        started.push(boards.renameBoard(from, slug === 'board' ? 'Board' : 'Board Two').then((renamed) => store.selectBoard(renamed)));
                        continue;
                    }
                    if (r.kind === 'outsideEdit' || r.kind === 'outsideMove' || r.kind === 'outsideDelete') {
                        const [path] = fileOf(r.id);
                        if (!path || !quiet()) { continue; }
                        if (r.kind === 'outsideDelete') {
                            disk.remove(path);
                            gone.add(r.id);
                        } else if (r.kind === 'outsideMove') {
                            disk.move(path, `${path.split('/').slice(0, 2).join('/')}/${r.lane}/${r.id}.md`);
                        } else {
                            const text = disk.files.get(path)!;
                            const next = { title: `outside ${++n}`, body: `${KanbanStore.extractMarkdownBody(text)}\nOutside ${n}.` };
                            disk.put(path, KanbanStore.serialise({ ...KanbanStore.deserialise(text)!, title: next.title }, next.body));
                            outside.set(r.id, next);
                        }
                        continue;
                    }
                    const card = store.get(r.id);
                    if (!card) { continue; }
                    if (r.kind === 'move') {
                        told(r.id, store.moveCardToLane(r.id, r.lane === 'doing' ? middle : r.lane));
                    } else if (r.kind === 'edit') {
                        requested.get(r.id)!.push(r.text);
                        card.description = r.text;
                        told(r.id, store.save(card));
                    } else if (r.kind === 'addAsset') {
                        told(r.id, store.addAsset(r.id, { path: `inbox/${r.file}` } as never));
                    } else if (r.kind === 'removeAsset') {
                        told(r.id, store.removeAsset(r.id, r.file));
                    } else {
                        started.push(store.delete(r.id).then(() => void gone.add(r.id), () => void refused.add(r.id)));
                    }
                }
                await s.waitFor(Promise.all(started));
                disk.wait = async () => undefined;
                disk.fails = () => false;
                await store.selectBoard(slug);

                expect([...disk.dirs].filter((d) => /^kanban\/[^/]+$/.test(d))).toEqual([`kanban/${slug}`]);
                for (const id of ids) {
                    const files = fileOf(id);
                    // R-KANBAN-1, and a card deleted here or outside is not brought back
                    expect(files.length).toBe(gone.has(id) ? 0 : 1);
                    if (gone.has(id)) { expect(store.get(id)).toBeUndefined(); continue; }
                    const text = disk.files.get(files[0]!)!;
                    const lane = files[0]!.split('/')[2]!;
                    const read = KanbanStore.deserialise(text)!;
                    // R-KANBAN-2
                    expect(read.title).toBe(outside.get(id)!.title);
                    expect(KanbanStore.extractMarkdownBody(text)).toBe(outside.get(id)!.body);
                    // R-KANBAN-3
                    const asked = requested.get(id)!;
                    if (refused.has(id)) { expect(asked).toContain(read.description); } else { expect(read.description).toBe(asked.at(-1)); }
                    if (!refused.has(id)) {
                        const attached = [...disk.files.keys()].filter((f) => f.startsWith(`kanban/${slug}/assets/${id}/`)).map((f) => f.split('/').at(-1)).sort();
                        expect((read.assets ?? []).map((a) => a.filename).sort()).toEqual(attached);
                    }
                    // The board shows the file, unless the file is in the archive
                    if (lane === 'archive') { expect(store.get(id)).toBeUndefined(); } else { expect(store.get(id)).toMatchObject({ lane, title: read.title, description: read.description }); }
                }
            }),
            fuzz(3000),
        );
    });
});

describe('creating a board', () => {
    it('never takes the place of a board that exists, and needs a name with letters or digits', async () => {
        await fc.assert(
            fc.asyncProperty(fc.array(fc.constantFrom('Team Plan', 'team plan', 'Team-Plan!', 'Other', '日本', '!!'), { minLength: 1, maxLength: 5 }), async (names) => {
                disk.reset();
                disk.dirs.add('kanban');
                const boards = new KanbanBoardConfigStore(KANBAN as never);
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
