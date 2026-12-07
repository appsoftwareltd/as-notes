import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', async () => (await import('./SafeFakeHost.js')).vscodeFake);
vi.mock('../SafeService', async () => (await import('./SafeFakeHost.js')).fakeEncryption(await vi.importActual('../SafeService.js')));

import * as kdbxweb from 'kdbxweb';
import { fake, newSession, readFakeSafe } from './SafeFakeHost.js';
import { SafeEditorPanel } from '../SafeEditorPanel.js';
import { clearCopied, copyEphemeral } from '../safeClipboard.js';
import { createSafe, findEntry, isInRecycleBin } from '../SafeService.js';

/**
 * The entry editor's host side (SafeEditorPanel) with a real safe in memory: what it does with
 * the editor's messages while the entry is moved or deleted in the tree, which secrets it sends
 * and when, and how custom fields are renamed.
 */
const PATH = '/safes/mine.kdbx';
const KEY = 'otpauth://totp/Sample?secret=JBSWY3DPEHPK3PXP&period=30&digits=6&algorithm=SHA1';

async function openEditor() {
    const session = await newSession();
    const db = createSafe('Mine', 'sample password');
    const root = db.getDefaultGroup();
    const email = db.createGroup(root, 'Email');
    const work = db.createGroup(root, 'Work');
    const entry = db.createEntry(email);
    entry.fields.set('Title', 'Mail');
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString('correct horse'));
    entry.fields.set('otp', kdbxweb.ProtectedValue.fromString(KEY));
    entry.fields.set('PIN', '1234');
    session.adopt(db, PATH, true);
    SafeEditorPanel.open(entry.uuid.id, session, { refresh() { } } as never, {} as never, { fsPath: '/ext' } as never);
    const panel = fake.panels[0]!;
    await panel.receive({ type: 'ready' });
    const view = () => (panel.posted.filter((m) => m.type === 'entry').at(-1) as unknown as { view: Record<string, unknown>; seen: number }).view;
    return { session, db, entry, email, work, panel, view, uuid: entry.uuid.id };
}

afterEach(() => SafeEditorPanel.closeAll());

describe('an entry moved or deleted in the tree while its editor is open', () => {
    it('stays in the group it was dragged to when the editor saves', async () => {
        const { session, db, entry, work, panel, view } = await openEditor();
        db.move(entry, work);
        session.markDirty();
        SafeEditorPanel.refreshOpen();
        expect(view().groupUuid).toBe(work.uuid.id);

        await panel.receive({ type: 'updateField', field: 'notes', value: 'typed after the move' });
        await panel.receive({ type: 'save' });

        expect(entry.parentGroup!.uuid.id).toBe(work.uuid.id);
        expect(readFakeSafe(PATH)[1]).toEqual([]); // not back in the root or in Email
    });

    it('moves when the person chooses a group in the editor', async () => {
        const { entry, work, panel, view } = await openEditor();
        await panel.receive({ type: 'moveToGroup', groupUuid: work.uuid.id });
        await panel.receive({ type: 'ready' });
        expect(view().groupUuid).toBe(work.uuid.id);
        await panel.receive({ type: 'save' });
        expect(entry.parentGroup!.uuid.id).toBe(work.uuid.id);
    });

    it('stays in the Recycle Bin: its editor closes, and neither a save nor a lock takes it back out', async () => {
        for (const then of ['save', 'lock'] as const) {
            const { session, db, entry, panel, uuid } = await openEditor();
            session.onBeforeSaveOnLock = async () => { if (await SafeEditorPanel.commitDirtyDrafts(session)) { session.markDirty(); } };
            session.hasUncommittedDrafts = () => SafeEditorPanel.hasUnsavedDrafts;
            await panel.receive({ type: 'updateField', field: 'title', value: 'typed and not saved' });
            expect(SafeEditorPanel.hasUnsavedDraft(uuid)).toBe(true);

            db.remove(entry);
            session.markDirty();
            if (then === 'save') {
                // The editor is still open when Save arrives
                await panel.receive({ type: 'save' });
            } else {
                await session.lock('idle', true);
            }

            expect(panel.disposed).toBe(true);
            const binned = findEntry(db, uuid)!;
            expect(isInRecycleBin(db, binned)).toBe(true);
            expect(String(binned.fields.get('Title'))).toBe('Mail');
            expect(SafeEditorPanel.hasUnsavedDrafts).toBe(false);
        }
    });

    it('closes the editors of deleted entries when the tree says so', async () => {
        const { session, db, entry, panel } = await openEditor();
        db.remove(entry);
        SafeEditorPanel.closeDeleted(session);
        expect(panel.disposed).toBe(true);
        expect(fake.told).toEqual([]); // no "unsaved changes" question for an entry that is gone
    });
});

describe('the secrets the editor is sent', () => {
    it('are the password, and the authenticator key only when it is asked for', async () => {
        const { panel } = await openEditor();
        const everything = JSON.stringify(panel.posted);
        expect(everything).toContain('correct horse');
        expect(everything).not.toContain('JBSWY3DPEHPK3PXP');
        expect((panel.posted.find((m) => m.type === 'entry') as unknown as { view: unknown }).view).toMatchObject({ hasAuthenticatorKey: true, totp: { digits: 6, period: 30, algorithm: 'SHA1' } });

        await panel.receive({ type: 'revealTotp' });
        expect(panel.posted.at(-1)).toEqual({ type: 'authenticatorKey', value: KEY });
    });

    it('never include the key in what follows a change to it', async () => {
        const { panel } = await openEditor();
        panel.posted.length = 0;
        await panel.receive({ type: 'setTotp', value: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' });
        await panel.receive({ type: 'setIcon', icon: 3 });
        await panel.receive({ type: 'save' });
        expect(panel.posted.map((m) => m.type)).toContain('authenticatorKeySaved');
        expect(JSON.stringify(panel.posted)).not.toContain('GEZDGNBVGY3TQOJQ');
    });
});

describe('a custom field', () => {
    it('keeps a value typed under its old name just after it was renamed', async () => {
        const { panel, view } = await openEditor();
        await panel.receive({ type: 'renameCustom', oldName: 'PIN', newName: 'Door code' });
        // Typed before the editor drew the new name
        await panel.receive({ type: 'updateCustom', name: 'PIN', value: '12345' });
        // Sent at once: the editor drew the new name without this value
        expect(view().customFields).toEqual({ 'Door code': '12345' });
        // And again after a second rename
        await panel.receive({ type: 'renameCustom', oldName: 'Door code', newName: 'Gate code' });
        await panel.receive({ type: 'updateCustom', name: 'PIN', value: '123456' });
        await panel.receive({ type: 'ready' });
        expect(view().customFields).toEqual({ 'Gate code': '123456' });
    });

    it('is not made by a value sent under a name that was never a field', async () => {
        const { panel, view } = await openEditor();
        await panel.receive({ type: 'updateCustom', name: 'Never there', value: 'x' });
        await panel.receive({ type: 'ready' });
        expect(view().customFields).toEqual({ PIN: '1234' });
    });

    it('says why it was not renamed', async () => {
        const { panel, view } = await openEditor();
        await panel.receive({ type: 'renameCustom', oldName: 'PIN', newName: 'Title' });
        await panel.receive({ type: 'renameCustom', oldName: 'Gone', newName: 'Anything' });
        await panel.receive({ type: 'renameCustom', oldName: 'PIN', newName: '  ' });
        expect(fake.told).toEqual([
            'warning: AS Notes: A field named "Title" already exists.',
            'warning: AS Notes: The field "Gone" is no longer there, so it was not renamed.',
            'warning: AS Notes: A field needs a name.',
        ]);
        expect(view().customFields).toEqual({ PIN: '1234' });
    });
});

describe('what an entry the editor is sent has taken in', () => {
    it('is counted in the editor\'s messages, so the editor knows what it typed since', async () => {
        const { panel } = await openEditor();
        const seen = () => (panel.posted.filter((m) => m.type === 'entry').at(-1) as unknown as { seen: number }).seen;
        expect(seen()).toBe(1); // "ready"
        await panel.receive({ type: 'updateField', field: 'notes', value: 'a' });
        await panel.receive({ type: 'updateField', field: 'notes', value: 'ab' });
        await panel.receive({ type: 'setIcon', icon: 2 });
        expect(seen()).toBe(4);
    });
});

describe('a save that is typed into while it runs', () => {
    it('ends with the entry sent again: the new version in the history, the typed text kept and still unsaved', async () => {
        const { panel } = await openEditor();
        await panel.receive({ type: 'updateField', field: 'notes', value: 'before the save' });
        let finish = (): void => undefined;
        const disk = new Promise<void>((resolve) => { finish = resolve; });
        fake.wait = () => disk;
        const saving = panel.receive({ type: 'save' });
        await new Promise((resolve) => setImmediate(resolve)); // the save has started
        await panel.receive({ type: 'updateField', field: 'notes', value: 'typed during the save' });
        panel.posted.length = 0;
        finish();
        await saving;

        // Without it the history list would be a version behind until something else drew the form
        const entry = panel.posted.find((m) => m.type === 'entry');
        expect(entry).toMatchObject({ dirty: true, seen: 4, view: { notes: 'typed during the save', historyCount: 1 } });
        expect(panel.posted.map((m) => m.type)).not.toContain('saved');
        expect(readFakeSafe(PATH)[2]).toEqual([]);
    });
});

describe('a secret copied from the safe', () => {
    it('is cleared from the clipboard when asked, if it is still there', async () => {
        await newSession();
        await copyEphemeral('correct horse', 'Password');
        expect(fake.clipboard).toBe('correct horse');
        expect(await clearCopied()).toBe(true);
        expect(fake.clipboard).toBe('');
        expect(await clearCopied()).toBe(false);
    });

    it('is left alone when the person copied something else since', async () => {
        await newSession();
        await copyEphemeral('correct horse', 'Password');
        fake.clipboard = 'a shopping list';
        expect(await clearCopied()).toBe(false);
        expect(fake.clipboard).toBe('a shopping list');
    });

    it('is cleared also when the delay is set to never', async () => {
        await newSession();
        fake.settings.clipboardClearSeconds = 0;
        await copyEphemeral('correct horse', 'Password');
        expect(await clearCopied()).toBe(true);
        expect(fake.clipboard).toBe('');
    });
});
