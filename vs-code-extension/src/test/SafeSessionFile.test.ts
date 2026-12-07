import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () => (await import('./SafeFakeHost.js')).vscodeFake);
vi.mock('../SafeService', async () => (await import('./SafeFakeHost.js')).fakeEncryption(await vi.importActual('../SafeService.js')));

import { fake, newSession, readFakeSafe } from './SafeFakeHost.js';
import { createSafe } from '../SafeService.js';

/**
 * The safe's file is also written by other programs: KeePassXC, a sync client. A save here
 * never replaces what they wrote without the person choosing to, and never leaves half a file:
 * the new safe is written beside the old one and takes its place in one step.
 */
const PATH = '/safes/mine.kdbx';
const AS_UNLOCKED = 'the safe as it was unlocked';
const THEIRS = 'the safe with an entry added in another program';
const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'utf-8'));

/** An unlocked safe whose file holds `AS_UNLOCKED`, with one change not saved yet. */
async function unlockedAndChanged() {
    const session = await newSession();
    fake.files.set(PATH, AS_UNLOCKED);
    const db = createSafe('Mine', 'sample password');
    const entry = db.createEntry(db.getDefaultGroup());
    session.adopt(db, PATH, false, bytes(AS_UNLOCKED));
    entry.fields.set('Title', 'changed here');
    session.markDirty();
    return { session, entry };
}
const questions = () => {
    const asked: string[] = [];
    return { asked, answer: (choice: unknown, save?: unknown) => { fake.answer = (kind, message) => { if (kind === 'save') { return save; } asked.push(message); return choice; }; } };
};

describe('saving the safe to its file', () => {
    it('writes the file when it is as it was unlocked, and again after its own save', async () => {
        const { session, entry } = await unlockedAndChanged();
        const q = questions();
        q.answer(undefined);
        await session.save();
        expect(readFakeSafe(PATH)[1]).toEqual([['changed here', '']]);
        entry.fields.set('Title', 'changed again');
        session.markDirty();
        await session.save();
        expect(readFakeSafe(PATH)[1]).toEqual([['changed again', '']]);
        expect(q.asked).toEqual([]);
        expect(session.isDirty).toBe(false);
    });

    it('asks before writing over a file another program changed, and writes nothing when the person cancels', async () => {
        const { session } = await unlockedAndChanged();
        fake.files.set(PATH, THEIRS);
        const q = questions();
        q.answer(undefined);

        await expect(session.save()).rejects.toThrow(/changed by another program/);

        expect(q.asked).toHaveLength(1);
        expect(q.asked[0]).toMatch(/changed by another program/);
        expect(fake.files.get(PATH)).toBe(THEIRS);
        expect([...fake.files.keys()]).toEqual([PATH]);
        expect(session.isDirty).toBe(true);
        expect(session.isUnlocked).toBe(true);
    });

    it('writes over the other program\'s file when the person chooses to', async () => {
        const { session } = await unlockedAndChanged();
        fake.files.set(PATH, THEIRS);
        questions().answer('Overwrite the File');
        await session.save();
        expect(readFakeSafe(PATH)[1]).toEqual([['changed here', '']]);
        expect(session.isDirty).toBe(false);
        // The file is now the one written here: the next save does not ask
        const q = questions();
        q.answer(undefined);
        session.markDirty();
        await session.save();
        expect(q.asked).toEqual([]);
    });

    it('saves a copy when the person chooses that, and leaves the file as the other program wrote it', async () => {
        const { session } = await unlockedAndChanged();
        fake.files.set(PATH, THEIRS);
        questions().answer('Save Mine as a Copy', { fsPath: '/safes/mine copy.kdbx' });
        await session.save();
        expect(fake.files.get(PATH)).toBe(THEIRS);
        expect(readFakeSafe('/safes/mine copy.kdbx')[1]).toEqual([['changed here', '']]);
        expect(fake.told.join('\n')).toMatch(/mine copy\.kdbx/);
        // Everything is on disk, so a lock needs no save, and a later change asks again
        expect(session.isDirty).toBe(false);
        session.markDirty();
        questions().answer(undefined);
        await expect(session.save()).rejects.toThrow(/changed by another program/);
        expect(fake.files.get(PATH)).toBe(THEIRS);
    });

    it('writes nothing when the person chooses a copy and then no place for it', async () => {
        const { session } = await unlockedAndChanged();
        fake.files.set(PATH, THEIRS);
        questions().answer('Save Mine as a Copy', undefined);
        await expect(session.save()).rejects.toThrow(/changed by another program/);
        expect([...fake.files.keys()]).toEqual([PATH]);
        expect(session.isDirty).toBe(true);
    });

    it('with no one to ask, saves a copy beside the file and locks', async () => {
        for (const reason of ['idle', 'window'] as const) {
            const { session } = await unlockedAndChanged();
            fake.files.set(PATH, THEIRS);
            const q = questions();
            q.answer('Overwrite the File');

            await session.lock(reason, true);

            expect(q.asked).toEqual([]);
            expect(session.isUnlocked).toBe(false);
            expect(fake.files.get(PATH)).toBe(THEIRS);
            const copies = [...fake.files.keys()].filter((f) => f !== PATH);
            expect(copies).toHaveLength(1);
            expect(copies[0]).toMatch(/^\/safes\/mine\.conflict-\d{8}-\d{6}\.kdbx$/);
            expect(readFakeSafe(copies[0]!)[1]).toEqual([['changed here', '']]);
            expect(fake.told.join('\n')).toContain(copies[0]);
        }
    });

    it('asks when a lock a person asked for finds the file changed, and stays open when they cancel', async () => {
        const { session } = await unlockedAndChanged();
        fake.files.set(PATH, THEIRS);
        const q = questions();
        q.answer(undefined);
        await session.lock('manual', true);
        expect(q.asked).toHaveLength(1);
        expect(session.isUnlocked).toBe(true);
        expect(session.isDirty).toBe(true);
        expect(fake.files.get(PATH)).toBe(THEIRS);
    });

    it('treats a file that was deleted or appeared as changed', async () => {
        const { session } = await unlockedAndChanged();
        fake.files.delete(PATH);
        questions().answer(undefined);
        await expect(session.save()).rejects.toThrow(/changed by another program/);
        expect(fake.files.has(PATH)).toBe(false);

        // A new safe that is not on disk yet finds a file in its place
        const fresh = await newSession();
        fresh.adopt(createSafe('Mine', 'sample password'), PATH, true);
        fake.files.set(PATH, THEIRS);
        questions().answer(undefined);
        await expect(fresh.save()).rejects.toThrow(/changed by another program/);
        expect(fake.files.get(PATH)).toBe(THEIRS);
    });

    it('does not write when it cannot read the file to compare it', async () => {
        const { session } = await unlockedAndChanged();
        fake.fails = (operation, path) => operation === 'read' && path === PATH;
        await expect(session.save()).rejects.toThrow();
        expect(fake.files.get(PATH)).toBe(AS_UNLOCKED);
        expect(session.isDirty).toBe(true);
    });
});

describe('replacing the safe file', () => {
    it('writes the new safe beside the old one, then renames it into place', async () => {
        const { session } = await unlockedAndChanged();
        await session.save();
        expect(fake.log).toHaveLength(2);
        const temporary = /^write (\/safes\/mine\.kdbx\.[0-9a-f]+\.tmp)$/.exec(fake.log[0]!)?.[1];
        expect(temporary).toBeDefined();
        expect(fake.log[1]).toBe(`rename ${temporary} -> ${PATH}`);
        expect([...fake.files.keys()]).toEqual([PATH]);
    });

    it('leaves the old safe whole when the write is cut short, and removes what it wrote', async () => {
        for (const failing of ['write', 'rename']) {
            const { session } = await unlockedAndChanged();
            fake.fails = (operation) => operation === failing;
            await expect(session.save()).rejects.toThrow();
            expect(fake.files.get(PATH)).toBe(AS_UNLOCKED);
            expect([...fake.files.keys()]).toEqual([PATH]);
            expect(session.isDirty).toBe(true);
            // Saved once the disk answers again
            fake.fails = () => false;
            await session.save();
            expect(readFakeSafe(PATH)[1]).toEqual([['changed here', '']]);
        }
    });
});
