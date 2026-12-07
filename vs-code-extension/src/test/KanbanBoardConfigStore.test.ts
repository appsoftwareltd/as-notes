import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () => (await import('./KanbanFakeDisk.js')).vscodeFake);

import { parse } from 'yaml';
import { disk, KANBAN } from './KanbanFakeDisk.js';
import { KanbanBoardConfigStore } from '../KanbanBoardConfigStore.js';
import { KanbanQueue } from '../KanbanQueue.js';

/**
 * A board's settings are in its board.yaml: its name, its lanes, the people and the labels.
 * The file is written by hand, by a sync client and by git too. A change made on the board is
 * made to the file as it is now, and a file that cannot be read is never replaced.
 */
const TEAM = 'name: Team Plan\nlanes:\n  - backlog\n  - doing\n  - done\nusers:\n  - Alex Sample\nlabels:\n  - bug\n';
const HOME = 'name: Home\nlanes:\n  - todo\n  - done\nlabels:\n  - garden\n';
const CONFLICT = '<<<<<<< ours\nname: Team Plan\n=======\nname: Team plan\n>>>>>>> theirs\nlanes:\n  - backlog\n';
const config = (slug: string) => parse(disk.files.get(`kanban/${slug}/board.yaml`)!) as { name: string; lanes: string[]; users?: string[]; labels?: string[] };

function boards(): KanbanBoardConfigStore {
    KanbanQueue.start(KANBAN as never);
    return new KanbanBoardConfigStore(KANBAN as never);
}

beforeEach(() => {
    disk.reset();
    disk.put('kanban/team/board.yaml', TEAM);
    disk.put('kanban/home/board.yaml', HOME);
});

describe("a board's settings file", () => {
    it('keeps its lanes, people and labels when a label is added while the board is being selected', async () => {
        const store = boards();
        await store.selectBoard('home');
        const selecting = store.selectBoard('team');
        const adding = store.addLabel('urgent');
        await Promise.all([selecting, adding]);

        expect(config('team')).toEqual({ name: 'Team Plan', lanes: ['backlog', 'doing', 'done'], users: ['Alex Sample'], labels: ['bug', 'urgent'] });
        expect(disk.files.get('kanban/home/board.yaml')).toBe(HOME);
    });

    it('is left as it is when it cannot be read, and the person is told', async () => {
        disk.put('kanban/team/board.yaml', CONFLICT);
        const store = boards();
        await store.selectBoard('team');
        expect(disk.told.join(' ')).toMatch(/board\.yaml/);

        await expect(store.addLabel('urgent')).rejects.toThrow(/board\.yaml/);
        await expect(store.addUser('Sam Example')).rejects.toThrow(/board\.yaml/);
        await expect(store.addLane('review')).rejects.toThrow(/board\.yaml/);
        await expect(store.renameBoard('team', 'Team')).rejects.toThrow(/board\.yaml/);
        await expect(store.renameBoard('team', 'Squad')).rejects.toThrow(/board\.yaml/);

        expect(disk.files.get('kanban/team/board.yaml')).toBe(CONFLICT);
        expect(disk.dirs.has('kanban/squad')).toBe(false);
    });

    it('is left as it is when its lanes are not a list', async () => {
        const text = 'name: Team Plan\nlanes: backlog, doing\n';
        disk.put('kanban/team/board.yaml', text);
        const store = boards();
        await store.selectBoard('team');
        await expect(store.addLabel('urgent')).rejects.toThrow(/board\.yaml/);
        expect(disk.files.get('kanban/team/board.yaml')).toBe(text);
    });

    it('is left as it is when the disk cannot read it', async () => {
        const store = boards();
        disk.fails = (operation, path) => operation === 'read' && path.endsWith('board.yaml');
        await store.selectBoard('team');
        await expect(store.addLabel('urgent')).rejects.toThrow();
        disk.fails = () => false;
        expect(disk.files.get('kanban/team/board.yaml')).toBe(TEAM);
        // Readable again: the change is made to the file as it is
        await store.addLabel('urgent');
        expect(config('team').labels).toEqual(['bug', 'urgent']);
    });

    it('keeps what was written into it outside when a change is made on the board', async () => {
        const store = boards();
        await store.selectBoard('team');
        disk.put('kanban/team/board.yaml', TEAM.replace('  - done\n', '  - review\n  - done\n').replace('  - bug\n', '  - bug\n  - docs\n'));

        await store.addUser('Sam Example');

        expect(config('team')).toEqual({ name: 'Team Plan', lanes: ['backlog', 'doing', 'review', 'done'], users: ['Alex Sample', 'Sam Example'], labels: ['bug', 'docs'] });
        expect(store.get().lanes).toEqual(['backlog', 'doing', 'review', 'done']);
    });

    it('gets the default lanes when the board has none yet, and keeps its name', async () => {
        disk.put('kanban/fresh/board.yaml', 'name: Fresh\n');
        disk.dirs.add('kanban/empty');
        const store = boards();
        await store.selectBoard('fresh');
        expect(store.get()).toMatchObject({ name: 'Fresh', lanes: ['todo', 'doing', 'done'] });
        await store.addLabel('bug');
        expect(config('fresh')).toEqual({ name: 'Fresh', lanes: ['todo', 'doing', 'done'], labels: ['bug'] });

        await store.selectBoard('empty');
        await store.addLabel('bug');
        expect(config('empty')).toMatchObject({ lanes: ['todo', 'doing', 'done'], labels: ['bug'] });
    });
});

describe('the lanes of a board', () => {
    it('are added, renamed, moved and removed in the file as it is', async () => {
        const store = boards();
        await store.selectBoard('team');
        await store.addLane('review');
        await store.renameLane('doing', 'in-progress');
        await store.moveLane('review', 'backlog');
        await store.removeLane('done');
        expect(config('team').lanes).toEqual(['review', 'backlog', 'in-progress']);
        expect(store.get().lanes).toEqual(['review', 'backlog', 'in-progress']);
    });

    it('are not given a name twice', async () => {
        const store = boards();
        await store.selectBoard('team');
        await expect(store.addLane('doing')).rejects.toThrow(/already/);
        await expect(store.renameLane('doing', 'done')).rejects.toThrow(/already/);
        expect(disk.files.get('kanban/team/board.yaml')).toBe(TEAM);
    });
});

describe('renaming and deleting a board', () => {
    it('renames the folder and keeps the settings', async () => {
        const store = boards();
        await store.selectBoard('team');
        expect(await store.renameBoard('team', 'Squad Plan')).toBe('squad-plan');
        expect(config('squad-plan')).toEqual({ name: 'Squad Plan', lanes: ['backlog', 'doing', 'done'], users: ['Alex Sample'], labels: ['bug'] });
        expect(disk.dirs.has('kanban/team')).toBe(false);
        expect(store.currentBoard).toBe('squad-plan');
    });

    it('does not rename a board onto another', async () => {
        const store = boards();
        await expect(store.renameBoard('team', 'Home')).rejects.toThrow();
        expect(disk.files.get('kanban/home/board.yaml')).toBe(HOME);
        expect(disk.files.get('kanban/team/board.yaml')).toBe(TEAM);
    });
});
