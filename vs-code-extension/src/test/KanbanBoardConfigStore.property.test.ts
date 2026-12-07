import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * The settings files of two boards, while a person switches between the boards, adds lanes,
 * people and labels, renames a board, and another program adds a label to a file. fast-check's
 * scheduler decides the order in which the disk answers.
 *
 *   R-BOARD-1  A board's file holds that board's settings: never the defaults, never the other
 *              board's lanes, people or labels.
 *   R-BOARD-2  Everything added on the board or by another program is in the file at the end.
 *
 * Another program writes only while the store is not between reading a file and writing it.
 *
 * Fixed seed and run count. `KANBAN_FUZZ_RUNS` and `KANBAN_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.KANBAN_FUZZ_SEED;
    return { numRuns: Number(process.env.KANBAN_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

vi.mock('vscode', async () => (await import('./KanbanFakeDisk.js')).vscodeFake);

import { parse, stringify } from 'yaml';
import { disk, KANBAN } from './KanbanFakeDisk.js';
import { KanbanBoardConfigStore } from '../KanbanBoardConfigStore.js';
import { KanbanStore } from '../KanbanStore.js';
import { slugifyBoard } from '../KanbanTypes.js';

type Settings = { name: string; lanes: string[]; users: string[]; labels: string[] };
const board = fc.constantFrom(0, 1);
const request = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('select' as const), board }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('addLabel' as const), name: fc.constantFrom('bug', 'docs', 'urgent') }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('addUser' as const), name: fc.constantFrom('Jo Bloggs', 'Sam Example') }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('addLane' as const), name: fc.constantFrom('review', 'blocked') }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('renameBoard' as const), board }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('outside' as const), board }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('pause' as const) }) },
);

async function letOneAnswer(s: fc.Scheduler): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    if (s.count() > 0) { await s.waitOne(); }
    await new Promise((resolve) => setImmediate(resolve));
}

describe('the settings files of two boards', () => {
    it('each hold their own board, with everything that was added to it', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(request, { minLength: 1, maxLength: 14 }), async (s, requests) => {
                disk.reset();
                // Each board's settings are marked with its number, so one found in the other's file shows
                const expected: Settings[] = [0, 1].map((i) => ({ name: `Board ${i}`, lanes: [`todo-${i}`, `done-${i}`], users: [`Person ${i}`], labels: [`label-${i}`] }));
                const slugs = ['board-0', 'board-1'];
                expected.forEach((e, i) => disk.put(`kanban/${slugs[i]}/board.yaml`, stringify(e)));
                const cards = new KanbanStore(KANBAN as never);
                const boards = new KanbanBoardConfigStore(KANBAN as never);
                await boards.selectBoard(slugs[0]!);
                await cards.selectBoard(slugs[0]!);

                const read = (i: number) => parse(disk.files.get(`kanban/${slugs[i]}/board.yaml`)!) as Settings;
                /** R-BOARD-1, at any moment: the file names its own board and nothing of the other's. */
                const ownSettings = () => {
                    for (const i of [0, 1]) {
                        const path = [...disk.files.keys()].find((f) => f.endsWith('board.yaml') && disk.files.get(f)!.includes(`todo-${i}`));
                        expect(path, `the file of board ${i}`).toBeDefined();
                        const text = disk.files.get(path!)!;
                        expect(text).toContain(`Person ${i}`);
                        expect(text).toContain(`label-${i}`);
                        expect(text).not.toMatch(new RegExp(`(todo|done|label)-${1 - i}|Person ${1 - i}`));
                    }
                    expect([...disk.files.keys()].filter((f) => f.endsWith('board.yaml'))).toHaveLength(2);
                };
                const quiet = () => disk.waiting === null || disk.waiting.operation === 'read' || disk.waiting.operation === 'list';
                let selected = 0;
                let n = 0;
                disk.wait = () => s.schedule(Promise.resolve());
                const started: Promise<unknown>[] = [];
                for (const r of requests) {
                    if (r.kind === 'pause') { await letOneAnswer(s); ownSettings(); continue; }
                    if (r.kind === 'select') {
                        selected = r.board;
                        started.push(cards.selectBoard(slugs[r.board]!), boards.selectBoard(slugs[r.board]!));
                    } else if (r.kind === 'addLabel') {
                        if (!expected[selected]!.labels.includes(r.name)) { expected[selected]!.labels.push(r.name); }
                        started.push(boards.addLabel(r.name));
                    } else if (r.kind === 'addUser') {
                        if (!expected[selected]!.users.includes(r.name)) { expected[selected]!.users.push(r.name); }
                        started.push(boards.addUser(r.name));
                    } else if (r.kind === 'addLane') {
                        const taken = expected[selected]!.lanes.includes(r.name);
                        if (!taken) { expected[selected]!.lanes.push(r.name); }
                        started.push(boards.addLane(r.name).then(() => expect(taken).toBe(false), () => expect(taken).toBe(true)));
                    } else if (r.kind === 'renameBoard') {
                        const from = slugs[r.board]!;
                        const name = `${expected[r.board]!.name} x`;
                        expected[r.board]!.name = name;
                        slugs[r.board] = slugifyBoard(name);
                        started.push(boards.renameBoard(from, name));
                    } else {
                        // Another program adds a label to the file as it is now
                        const path = [...disk.files.keys()].find((f) => f.endsWith('board.yaml') && disk.files.get(f)!.includes(`todo-${r.board}`));
                        if (!path || !quiet()) { continue; }
                        const now = parse(disk.files.get(path)!) as Settings;
                        const label = `outside-${++n}-label-${r.board}`;
                        disk.put(path, stringify({ ...now, labels: [...now.labels, label] }));
                        expected[r.board]!.labels.push(label);
                    }
                }
                await s.waitFor(Promise.all(started));
                disk.wait = async () => undefined;
                ownSettings();

                // R-BOARD-2
                const sorted = (e: Settings) => ({ name: e.name, lanes: e.lanes, users: [...(e.users ?? [])].sort(), labels: [...(e.labels ?? [])].sort() });
                for (const i of [0, 1]) { expect(sorted(read(i))).toEqual(sorted(expected[i]!)); }
                expect(boards.currentBoard).toBe(slugs[selected]);
                await boards.reload();
                expect(sorted(boards.get() as Settings)).toEqual(sorted(expected[selected]!));
            }),
            fuzz(2000),
        );
    });
});
