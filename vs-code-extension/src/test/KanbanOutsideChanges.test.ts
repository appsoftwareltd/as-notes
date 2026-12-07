import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () => (await import('./KanbanFakeDisk.js')).vscodeFake);

import { disk, KANBAN } from './KanbanFakeDisk.js';
import { KanbanBoardConfigStore } from '../KanbanBoardConfigStore.js';
import { KanbanStore } from '../KanbanStore.js';
import type { Card } from '../KanbanTypes.js';

/**
 * Card files are also written by a person in an editor, a sync client, git and other programs.
 * The store holds each card in memory, so every write is checked against the file as it is now:
 * what changed outside is kept, and what the person changed on the board is added to it.
 */
const card = (over: Partial<Card> = {}): Card => ({ id: 'card_a', title: 'Order seeds', lane: 'todo', created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z', description: '', ...over });
const file = (lane: string, id = 'card_a') => `kanban/board/${lane}/${id}.md`;
const cardFiles = () => [...disk.files.keys()].filter((f) => f.endsWith('.md')).sort();

async function boardWith(text: string): Promise<KanbanStore> {
    disk.put(file('todo'), text);
    for (const lane of ['doing', 'done']) { disk.dirs.add(`kanban/board/${lane}`); }
    const store = new KanbanStore(KANBAN as never);
    await store.selectBoard('board');
    return store;
}

beforeEach(() => disk.reset());

describe('a card file changed outside the board', () => {
    it('keeps a title and a description written outside when the card is then dragged', async () => {
        const store = await boardWith(KanbanStore.serialise(card(), '## entry 2026-01-06\nRang the supplier.\n'));
        disk.put(file('todo'), KanbanStore.serialise(card({ title: 'Order seeds and bulbs', description: 'Before March.' }), '## entry 2026-01-06\nRang the supplier.\n\n## entry 2026-01-07\nThey rang back.\n'));

        const held = store.get('card_a')!;
        held.sortOrder = 4;
        await store.moveCardToLane('card_a', 'doing');

        expect(cardFiles()).toEqual([file('doing')]);
        const written = disk.files.get(file('doing'))!;
        expect(KanbanStore.deserialise(written)).toMatchObject({ title: 'Order seeds and bulbs', description: 'Before March.', sortOrder: 4 });
        expect(written).toContain('They rang back.');
        expect(store.get('card_a')).toMatchObject({ title: 'Order seeds and bulbs', lane: 'doing' });
    });

    it('takes what the person changed on the board over the same field changed outside', async () => {
        const store = await boardWith(KanbanStore.serialise(card({ assignee: 'Alex Sample' })));
        disk.put(file('todo'), KanbanStore.serialise(card({ assignee: 'Sam Example', priority: 'p2' })));

        const held = store.get('card_a')!;
        held.assignee = 'Jo Bloggs';
        await store.save(held);

        expect(KanbanStore.deserialise(disk.files.get(file('todo'))!)).toMatchObject({ assignee: 'Jo Bloggs', priority: 'p2' });
    });

    it('writes one file when the card file was moved to another lane outside', async () => {
        const store = await boardWith(KanbanStore.serialise(card(), 'Body text.\n'));
        disk.move(file('todo'), file('done'));

        await store.moveCardToLane('card_a', 'doing');

        expect(cardFiles()).toEqual([file('doing')]);
        expect(disk.files.get(file('doing'))).toContain('Body text.');
    });

    it('leaves the card in the lane it was moved to outside when only a field is edited', async () => {
        const store = await boardWith(KanbanStore.serialise(card(), 'Body text.\n'));
        disk.move(file('todo'), file('done'));

        const held = store.get('card_a')!;
        held.priority = 'p1';
        await store.save(held);

        expect(cardFiles()).toEqual([file('done')]);
        expect(store.get('card_a')).toMatchObject({ lane: 'done', priority: 'p1' });
    });

    it('does not bring back a card whose file was deleted outside, and says so', async () => {
        const store = await boardWith(KanbanStore.serialise(card(), 'Body text.\n'));
        disk.remove(file('todo'));

        const held = store.get('card_a')!;
        held.priority = 'p1';
        await expect(store.save(held)).rejects.toThrow(/deleted/);

        expect(cardFiles()).toEqual([]);
        expect(store.get('card_a')).toBeUndefined();
    });

    it('does not write over a card file it cannot read', async () => {
        const text = KanbanStore.serialise(card(), 'Body text.\n');
        const store = await boardWith(text);
        disk.fails = (operation, path) => operation === 'read' && path === file('todo');

        const held = store.get('card_a')!;
        held.priority = 'p1';
        await expect(store.save(held)).rejects.toThrow();

        expect(disk.files.get(file('todo'))).toBe(text);
    });

    it('shows the card as it is on disk after a write that failed', async () => {
        const store = await boardWith(KanbanStore.serialise(card({ priority: 'p3' })));
        disk.fails = (operation) => operation === 'write';

        const held = store.get('card_a')!;
        held.priority = 'p1';
        await expect(store.save(held)).rejects.toThrow();

        expect(store.get('card_a')).toMatchObject({ priority: 'p3' });
    });

    it('reads the file again on reload', async () => {
        const store = await boardWith(KanbanStore.serialise(card()));
        disk.put(file('todo'), KanbanStore.serialise(card({ title: 'Order bulbs' })));
        await store.reload();
        expect(store.get('card_a')!.title).toBe('Order bulbs');
    });
});

describe('a card write asked for while its board is renamed or deleted', () => {
    it('lands in the renamed folder, and does not make the old one again', async () => {
        const store = await boardWith(KanbanStore.serialise(card(), 'Body text.\n'));
        const boards = new KanbanBoardConfigStore(KANBAN as never);
        const renaming = boards.renameBoard('board', 'Garden Board');
        // Asked for before the folder is renamed, written after
        const held = store.get('card_a')!;
        held.priority = 'p1';
        await Promise.all([renaming, store.save(held)]);

        expect(cardFiles()).toEqual(['kanban/garden-board/todo/card_a.md']);
        expect(disk.files.get('kanban/garden-board/todo/card_a.md')).toContain('Body text.');
        expect(KanbanStore.deserialise(disk.files.get('kanban/garden-board/todo/card_a.md')!)!.priority).toBe('p1');
        expect(disk.dirs.has('kanban/board')).toBe(false);
        expect(store.currentBoard).toBe('garden-board');
    });

    it('is not made for a board that was deleted', async () => {
        const store = await boardWith(KanbanStore.serialise(card()));
        const boards = new KanbanBoardConfigStore(KANBAN as never);
        const deleting = boards.deleteBoard('board');
        const held = store.get('card_a')!;
        held.priority = 'p1';
        await Promise.all([deleting, store.save(held)]);

        expect(cardFiles()).toEqual([]);
        expect(disk.dirs.has('kanban/board')).toBe(false);
        expect(store.currentBoard).toBe('');
        expect(store.getAll()).toEqual([]);
    });
});

describe('a card file as it was written', () => {
    it('keeps the line endings of a body written with CRLF', async () => {
        const body = '## entry 2026-01-06\r\nRang the supplier.\r\n';
        const store = await boardWith(`---\r\ntitle: Order seeds\r\ncreated: c\r\nupdated: u\r\n---\r\n${body}`);

        const held = store.get('card_a')!;
        held.priority = 'p1';
        await store.save(held);

        const written = disk.files.get(file('todo'))!;
        expect(KanbanStore.extractMarkdownBody(written)).toBe(body);
        // One kind of line ending in the file
        expect(written.replace(/\r\n/g, '')).not.toContain('\n');
        expect(KanbanStore.deserialise(written)).toMatchObject({ title: 'Order seeds', priority: 'p1' });
    });

    it('does not copy the YAML of a card with no front matter fences into its body', async () => {
        const store = await boardWith('title: Order seeds\ncreated: c\nupdated: u\ndescription: Before March.\n');

        const held = store.get('card_a')!;
        held.priority = 'p1';
        await store.save(held);

        const written = disk.files.get(file('todo'))!;
        expect(KanbanStore.extractMarkdownBody(written)).toBe('');
        expect(written.match(/title:/g)).toHaveLength(1);
        expect(KanbanStore.deserialise(written)).toMatchObject({ title: 'Order seeds', description: 'Before March.', priority: 'p1' });
    });
});

describe('an attachment named in a card file', () => {
    const traversal = '../../../../Garden plan.md';

    it('is removed only when its name is a plain file name', async () => {
        disk.put('Garden plan.md', 'A note.');
        const store = await boardWith(`---\ntitle: Order seeds\ncreated: c\nupdated: u\nassets:\n  - filename: ${traversal}\n    added: x\n---\n`);

        await expect(store.removeAsset('card_a', traversal)).rejects.toThrow(/file name/);
        for (const name of ['..', '.', '', 'a/b.txt', 'a\\b.txt']) {
            await expect(store.removeAsset('card_a', name)).rejects.toThrow(/file name/);
        }

        expect(disk.files.get('Garden plan.md')).toBe('A note.');
    });

    it('is opened only when its name is a plain file name', async () => {
        const store = await boardWith(KanbanStore.serialise(card()));
        expect(() => store.getAssetUri('card_a', traversal)).toThrow(/file name/);
        expect(store.getAssetUri('card_a', 'plan.pdf')).toMatchObject({ path: 'kanban/board/assets/card_a/plan.pdf' });
    });

    it('is not offered when the card file gives it a name that is a path', async () => {
        const store = await boardWith(`---\ntitle: Order seeds\ncreated: c\nupdated: u\nassets:\n  - filename: ${traversal}\n    added: x\n  - filename: plan.pdf\n    added: x\n---\n`);
        expect(store.get('card_a')!.assets).toEqual([{ filename: 'plan.pdf', added: 'x' }]);
    });
});
