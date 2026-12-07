import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () => (await import('./KanbanFakeDisk.js')).vscodeFake);

import { parse } from 'yaml';
import { disk, KANBAN } from './KanbanFakeDisk.js';
import { KanbanBoardConfigStore } from '../KanbanBoardConfigStore.js';
import { KanbanEditorPanel } from '../KanbanEditorPanel.js';
import { KanbanQueue } from '../KanbanQueue.js';
import { KanbanStore } from '../KanbanStore.js';
import type { Card } from '../KanbanTypes.js';

/**
 * The board panel (KanbanEditorPanel) with its two stores on a disk in memory: what it does
 * with each message of the webview, and what it sends back. A message that cannot be carried
 * out is told to the person, and the board is sent again as it is on disk.
 */
type State = { cards: Card[]; config: { name: string; lanes: string[] }; boardSlug: string };
const card = (id: string, over: Partial<Card> = {}): Card => ({ id, title: id, lane: 'todo', created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z', description: '', ...over });
const file = (lane: string, id: string) => `kanban/team/${lane}/${id}.md`;
const lanes = () => (parse(disk.files.get('kanban/team/board.yaml')!) as { lanes: string[] }).lanes;

/** The two stores with the board selected, as the extension has them before any panel is opened. */
async function selectTeam() {
    const store = new KanbanStore(KANBAN as never);
    const config = new KanbanBoardConfigStore(KANBAN as never);
    await store.selectBoard('team');
    await config.selectBoard('team');
    return { store, config };
}

async function openBoard(stores?: Awaited<ReturnType<typeof selectTeam>>) {
    const { store, config } = stores ?? await selectTeam();
    const posted: { type: string; state?: State }[] = [];
    let receive: (message: unknown) => Promise<void> = async () => undefined;
    const panel = {
        webview: {
            options: {}, html: '', cspSource: 'vscode-resource:',
            asWebviewUri: (u: { path: string }) => u.path,
            onDidReceiveMessage: (handler: (message: unknown) => Promise<void>) => { receive = handler; return { dispose() { } }; },
            postMessage: async (message: { type: string }) => { posted.push(message); return true; },
        },
        reveal() { }, onDidDispose: () => ({ dispose() { } }),
    };
    KanbanEditorPanel.revive(panel as never, { path: 'ext' } as never, store, config);
    await receive({ type: 'ready' });
    // Wait for what the panel asked of the stores when it opened, without asking for more
    await KanbanQueue.of(KANBAN as never).run(async () => undefined);
    const states = () => posted.filter((m) => m.type === 'stateUpdate');
    const state = () => states().at(-1)!.state!;
    return { store, config, receive: (message: unknown) => receive(message), states, state, shown: (id: string) => state().cards.find((c) => c.id === id) };
}

beforeEach(() => {
    disk.reset();
    disk.put('kanban/team/board.yaml', 'name: Team Plan\nlanes:\n  - todo\n  - doing\n  - review\n  - done\n');
    for (const lane of ['todo', 'doing', 'review', 'done']) { disk.dirs.add(`kanban/team/${lane}`); }
    disk.put(file('todo', 'card_a'), KanbanStore.serialise(card('card_a', { priority: 'p3', assignee: 'Alex Sample' }), 'Body text.\n'));
    disk.put(file('doing', 'card_b'), KanbanStore.serialise(card('card_b', { lane: 'doing' })));
});

describe('opening the board', () => {
    it('reads the card files again: they may have changed while no panel was open', async () => {
        const stores = await selectTeam();
        disk.put(file('todo', 'card_a'), KanbanStore.serialise(card('card_a', { title: 'Changed while closed' })));
        disk.put('kanban/team/board.yaml', 'name: Team Plan\nlanes:\n  - todo\n  - done\n');
        const board = await openBoard(stores);
        expect(board.shown('card_a')!.title).toBe('Changed while closed');
        expect(board.state().config.lanes).toEqual(['todo', 'done']);
    });

    it('sends the cards of each lane in their sort order', async () => {
        disk.put(file('todo', 'card_c'), KanbanStore.serialise(card('card_c', { sortOrder: 1 })));
        disk.put(file('todo', 'card_a'), KanbanStore.serialise(card('card_a', { sortOrder: 2 })));
        const board = await openBoard();
        expect(board.state().cards.filter((c) => c.lane === 'todo').map((c) => c.id)).toEqual(['card_c', 'card_a']);
    });
});

describe('a card save that fails', () => {
    it('is told to the person, and the card is shown as it is on disk', async () => {
        const board = await openBoard();
        disk.fails = (operation, path) => operation === 'write' && path === file('todo', 'card_a');

        await board.receive({ type: 'updateCardMeta', cardId: 'card_a', priority: 'p1', assignee: null });

        expect(disk.told).toEqual(['AS Notes: The card could not be saved. The board shows what is on disk. The AS Notes log has the detail.']);
        expect(board.shown('card_a')).toMatchObject({ priority: 'p3', assignee: 'Alex Sample' });
        expect(KanbanStore.deserialise(disk.files.get(file('todo', 'card_a'))!)).toMatchObject({ priority: 'p3', assignee: 'Alex Sample' });
    });

    it('says so when the card was deleted outside the board', async () => {
        const board = await openBoard();
        disk.remove(file('todo', 'card_a'));
        await board.receive({ type: 'moveCard', cardId: 'card_a', lane: 'done', sortOrder: 3 });
        expect(disk.told.join(' ')).toMatch(/was deleted outside the board/);
        expect(board.shown('card_a')).toBeUndefined();
        expect(disk.files.has(file('done', 'card_a'))).toBe(false);
    });

    it('never tells the person the name of an error or a path', async () => {
        const board = await openBoard();
        disk.fails = (operation) => operation === 'write' || operation === 'delete' || operation === 'rename';
        disk.answer = (kind) => (kind === 'input' ? 'qa' : 'Yes');
        for (const message of [{ type: 'moveCard', cardId: 'card_a', lane: 'done' }, { type: 'createCard', title: 'New card', lane: 'todo' }, { type: 'deleteCard', cardId: 'card_a' }, { type: 'archiveCard', cardId: 'card_a' }, { type: 'renameLane', laneId: 'doing' }, { type: 'removeLane', laneId: 'doing' }, { type: 'moveLane', sourceLaneId: 'doing', targetLaneId: 'review' }, { type: 'addLabel', name: 'bug' }]) {
            await board.receive(message);
        }
        expect(disk.told).toHaveLength(8);
        for (const words of disk.told) { expect(words).not.toMatch(/Unavailable|Error|kanban\/|undefined/); }
        expect(board.state().cards.map((c) => `${c.id}@${c.lane}`).sort()).toEqual(['card_a@todo', 'card_b@doing']);
    });
});

describe('editing a card', () => {
    it('changes the fields the dialog names and leaves the others as they are on disk', async () => {
        const board = await openBoard();
        // Changed elsewhere after the dialog was opened
        disk.put(file('todo', 'card_a'), KanbanStore.serialise(card('card_a', { priority: 'p3', assignee: 'Alex Sample', description: 'Written elsewhere.' }), 'Body text.\n'));

        await board.receive({ type: 'updateCardMeta', cardId: 'card_a', priority: 'p1', assignee: null });

        expect(KanbanStore.deserialise(disk.files.get(file('todo', 'card_a'))!)).toMatchObject({ priority: 'p1', assignee: undefined, description: 'Written elsewhere.' });
    });

    it('refuses a lane the board does not have', async () => {
        const board = await openBoard();
        const sent = board.states().length;
        await board.receive({ type: 'moveCard', cardId: 'card_a', lane: '../../elsewhere' });
        await board.receive({ type: 'updateCardMeta', cardId: 'card_a', lane: 'assets' });
        expect(disk.told).toHaveLength(2);
        // The board is sent again after each, as it is on disk
        expect(board.states().length).toBe(sent + 2);
        expect(board.shown('card_a')!.lane).toBe('todo');
        expect([...disk.files.keys()].filter((f) => f.endsWith('card_a.md'))).toEqual([file('todo', 'card_a')]);
    });
});

describe('renaming and removing a lane', () => {
    it('renames the folder with its cards, then the lane', async () => {
        const board = await openBoard();
        disk.answer = () => 'In Progress';
        await board.receive({ type: 'renameLane', laneId: 'doing' });
        expect(lanes()).toEqual(['todo', 'in-progress', 'review', 'done']);
        expect(disk.files.has(file('in-progress', 'card_b'))).toBe(true);
        expect(board.shown('card_b')!.lane).toBe('in-progress');
        expect(disk.told).toEqual([]);
    });

    it('keeps the lane and its cards when the folder cannot be renamed, and says so', async () => {
        const board = await openBoard();
        // A folder of the new name that holds files, left by another program
        disk.put('kanban/team/qa/notes.txt', 'Not a card.');
        disk.answer = () => 'qa';
        await board.receive({ type: 'renameLane', laneId: 'doing' });
        expect(disk.told.join(' ')).toMatch(/lane was not renamed/);
        expect(lanes()).toEqual(['todo', 'doing', 'review', 'done']);
        expect(disk.files.has(file('doing', 'card_b'))).toBe(true);
        expect(board.shown('card_b')!.lane).toBe('doing');
    });

    it('lets a lane take the name of a lane that was removed', async () => {
        const board = await openBoard();
        await board.receive({ type: 'removeLane', laneId: 'review' });
        expect(disk.dirs.has('kanban/team/review')).toBe(false);
        disk.answer = () => 'review';
        await board.receive({ type: 'renameLane', laneId: 'doing' });
        expect(lanes()).toEqual(['todo', 'review', 'done']);
        expect(disk.files.has(file('review', 'card_b'))).toBe(true);
        expect(disk.told).toEqual([]);
    });

    it('puts the folder back when the settings file cannot take the new name', async () => {
        const board = await openBoard();
        disk.put('kanban/team/board.yaml', 'lanes: [todo\n');
        disk.answer = () => 'qa';
        await board.receive({ type: 'renameLane', laneId: 'doing' });
        expect(disk.told.join(' ')).toMatch(/board\.yaml/);
        expect(disk.files.has(file('doing', 'card_b'))).toBe(true);
        expect(disk.dirs.has('kanban/team/qa')).toBe(false);
    });
});

describe('an attachment', () => {
    it('is not opened or removed under a name that is a path', async () => {
        disk.put('Garden plan.md', 'A note.');
        const board = await openBoard();
        await board.receive({ type: 'removeAsset', cardId: 'card_a', filename: '../../../../Garden plan.md' });
        await board.receive({ type: 'openAsset', cardId: 'card_a', filename: '../../../../Garden plan.md' });
        expect(disk.files.get('Garden plan.md')).toBe('A note.');
        expect(disk.commands).toEqual([]);
        expect(disk.told).toHaveLength(2);
    });
});
