import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * Saving the password safe while a person goes on working: typing during a save, saving from
 * two editors, attaching files, locking, a disk that fails for a while, and pointing AS Notes
 * at another safe file. fast-check's scheduler decides when the (slow) encryption and the disk
 * answer. The rules:
 *
 *   R-SAFE-1  What was typed is in the editor, or on disk, at the end: a save never drops text
 *             typed while it ran.
 *   R-SAFE-2  When nothing is being saved and nothing is marked unsaved, the file holds the
 *             newest state, whatever order the writes finish in and whichever of them fail.
 *   R-SAFE-3  A safe is only ever written to the file it was opened from.
 *   R-SAFE-4  A lock that saves loses nothing: when the safe is locked, the file holds
 *             everything typed in the editors before they closed.
 *
 * Modelled in spec/safe-save. Encryption is replaced by writing the titles, notes and
 * attachment names as text, read when kdbxweb reads them (SafeFakeHost.fakeEncryption).
 *
 * Fixed seed and run count. `SAFE_FUZZ_RUNS` and `SAFE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.SAFE_FUZZ_SEED;
    return { numRuns: Number(process.env.SAFE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

vi.mock('vscode', async () => (await import('./SafeFakeHost.js')).vscodeFake);
vi.mock('../SafeService', async () => (await import('./SafeFakeHost.js')).fakeEncryption(await vi.importActual('../SafeService.js')));

import { fake, newSession, readFakeSafe } from './SafeFakeHost.js';
import { SafeEditorPanel } from '../SafeEditorPanel.js';
import { createSafe } from '../SafeService.js';
import type { SafeSessionService } from '../SafeSessionService.js';

const MINE = '/safes/mine.kdbx';

function openSampleSafe(session: SafeSessionService, name: string, path: string) {
    const db = createSafe(name, 'sample password');
    const entries = [db.createEntry(db.getDefaultGroup()), db.createEntry(db.getDefaultGroup())];
    entries.forEach((e, i) => e.fields.set('Title', `start ${i}`));
    session.adopt(db, path, true);
    return { db, entries };
}

/** The session wired to its editors as SafeFeature wires it. */
function wireEditors(session: SafeSessionService) {
    session.onBeforeSaveOnLock = async () => { if (await SafeEditorPanel.commitDirtyDrafts(session)) { session.markDirty(); } };
    session.hasUncommittedDrafts = () => SafeEditorPanel.hasUnsavedDrafts;
    session.onDidChangeState(() => { if (!session.isUnlocked) { SafeEditorPanel.closeAll(); } });
}

async function openEditors(session: SafeSessionService, entries: { uuid: { id: string } }[]) {
    for (const e of entries) SafeEditorPanel.open(e.uuid.id, session, { refresh() { } } as never, {} as never, { fsPath: '/ext' } as never);
    for (const p of fake.panels) await p.receive({ type: 'ready' });
}

const request = fc.oneof(
    { weight: 5, arbitrary: fc.record({ kind: fc.constant('type' as const), editor: fc.constantFrom(0, 1), field: fc.constantFrom('title', 'notes'), text: fc.stringMatching(/^[a-z]{1,5}$/) }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('save' as const), editor: fc.constantFrom(0, 1) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('attach' as const), editor: fc.constantFrom(0, 1), name: fc.constantFrom('codes.txt', 'card.png') }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('repoint' as const) }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant('pause' as const) }) },
);

/** Let what was asked for start, and one of its answers come. */
async function letOneAnswer(s: fc.Scheduler): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    if (s.count() > 0) { await s.waitOne(); }
    await new Promise((resolve) => setImmediate(resolve));
}

describe('saving the safe', () => {
    it('keeps text typed during a save, writes the newest state last, and only to its own file', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(request, { minLength: 1, maxLength: 12 }), async (s, requests) => {
                const session = await newSession();
                await session.setSafePath(MINE);
                const { entries } = openSampleSafe(session, 'Mine', MINE);
                fake.files.set('/safes/other.kdbx', 'the other safe');
                for (const name of ['codes.txt', 'card.png']) { fake.files.set(`/inbox/${name}`, name); }
                fake.answer = () => undefined;
                await openEditors(session, entries);

                fake.wait = () => s.schedule(Promise.resolve());
                const typed = entries.map((_, i) => ({ title: `start ${i}`, notes: '' }));
                const attached = entries.map(() => new Set<string>());
                const running: Promise<unknown>[] = [];
                for (const r of requests) {
                    if (r.kind === 'type') {
                        typed[r.editor]![r.field as 'title' | 'notes'] = r.text;
                        running.push(fake.panels[r.editor]!.receive({ type: 'updateField', field: r.field, value: r.text }));
                    } else if (r.kind === 'save') {
                        running.push(fake.panels[r.editor]!.receive({ type: 'save' }));
                    } else if (r.kind === 'attach') {
                        fake.answer = (kind) => (kind === 'open' ? [{ fsPath: `/inbox/${r.name}` }] : undefined);
                        attached[r.editor]!.add(r.name);
                        running.push(fake.panels[r.editor]!.receive({ type: 'addAttachment' }));
                        await new Promise((resolve) => setImmediate(resolve)); // the file is picked
                    } else if (r.kind === 'repoint') {
                        await session.setSafePath('/safes/other.kdbx');
                    } else {
                        await letOneAnswer(s);
                    }
                }
                await s.waitFor(Promise.all(running));
                fake.wait = async () => undefined;

                // R-SAFE-1: every editor still shows what was typed last
                for (const [i, p] of fake.panels.entries()) {
                    p.posted.length = 0;
                    await p.receive({ type: 'ready' });
                    const shown = p.posted.find((m) => m.type === 'entry') as unknown as { view: { attachmentNames: string[] } };
                    expect(shown).toMatchObject({ view: typed[i] });
                    expect([...shown.view.attachmentNames].sort()).toEqual([...attached[i]!].sort());
                }
                // R-SAFE-2: nothing unsaved in an editor or the session means the file is current
                for (const p of fake.panels) await p.receive({ type: 'save' });
                expect(session.isDirty).toBe(false);
                expect(readFakeSafe(MINE)).toEqual(['Mine', typed.map((t) => [t.title, t.notes]), attached.map((names) => [...names].sort())]);
                // R-SAFE-3, and nothing but the two safes is left on disk beside what was attached
                expect(fake.files.get('/safes/other.kdbx')).toBe('the other safe');
                expect([...fake.files.keys()].filter((f) => f.startsWith('/safes/')).sort()).toEqual([MINE, '/safes/other.kdbx']);
                expect(fake.told.filter((t) => !t.startsWith('info:'))).toEqual([]);
                SafeEditorPanel.closeAll();
                session.dispose();
            }),
            fuzz(300),
        );
    });

    it('leaves the file current whenever nothing is being saved or marked unsaved, also when writes fail', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(fc.constantFrom('change', 'save', 'pause', 'pause', 'fail', 'heal'), { minLength: 1, maxLength: 14 }), async (s, steps) => {
                const session = await newSession();
                await session.setSafePath(MINE);
                const { entries } = openSampleSafe(session, 'Mine', MINE);
                fake.wait = () => s.schedule(Promise.resolve());
                let saving = 0;
                let failed = 0;
                let n = 0;
                const latest = () => (n ? `title ${n}` : 'start 0');
                /** R-SAFE-2, at any moment. A safe that was never written has no file. */
                const fileIsCurrent = () => {
                    if (saving > 0 || session.isDirty) { return; }
                    expect(readFakeSafe(MINE)[1][0]![0]).toBe(latest());
                };
                const running: Promise<unknown>[] = [];
                // The safe is new: its first save makes the file
                running.push(session.save());
                await s.waitFor(running[0]!);
                for (const step of steps) {
                    if (step === 'change') { entries[0]!.fields.set('Title', `title ${++n}`); session.markDirty(); }
                    else if (step === 'save') { saving++; running.push(session.save().catch(() => void failed++).finally(() => void saving--)); }
                    else if (step === 'fail') { fake.fails = (operation) => operation === 'write' || operation === 'rename' || operation === 'encrypt'; }
                    else if (step === 'heal') { fake.fails = () => false; }
                    else { await letOneAnswer(s); fileIsCurrent(); }
                }
                await s.waitFor(Promise.all(running));
                fileIsCurrent();
                // A save that failed left the safe marked unsaved, and no part of a file behind
                if (failed > 0 && n > 0 && readFakeSafe(MINE)[1][0]![0] !== latest()) { expect(session.isDirty).toBe(true); }
                expect([...fake.files.keys()]).toEqual([MINE]);
                // Once the disk answers again, one save makes the file current
                fake.fails = () => false;
                fake.wait = async () => undefined;
                await session.save();
                expect(session.isDirty).toBe(false);
                expect(readFakeSafe(MINE)[1][0]![0]).toBe(latest());
                session.dispose();
            }),
            fuzz(500),
        );
    });

    it('locking waits for a save in flight and writes changes made during it', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.boolean(), fc.boolean(), fc.boolean(), async (s, saving, changeDuring, late) => {
                const session = await newSession();
                await session.setSafePath(MINE);
                const { entries } = openSampleSafe(session, 'Mine', MINE);
                fake.wait = () => s.schedule(Promise.resolve());
                const running: Promise<unknown>[] = [];
                if (saving) {
                    running.push(session.save());
                    await new Promise((resolve) => setImmediate(resolve)); // the save has started
                }
                if (changeDuring) { entries[0]!.fields.set('Title', 'changed'); session.markDirty(); }
                let atLock = '';
                const locked = session.lock('manual', true).then(() => { atLock = fake.files.get(MINE)!; });
                running.push(locked, session.lock('idle', true));
                let last = changeDuring ? 'changed' : 'start 0';
                if (late) {
                    // Changed while the lock is saving
                    await letOneAnswer(s);
                    if (session.isUnlocked) { entries[0]!.fields.set('Title', 'late'); session.markDirty(); last = 'late'; }
                }
                await s.waitFor(Promise.all(running));
                expect(session.isUnlocked).toBe(false);
                // The file is current by the time the lock ends
                expect((JSON.parse(atLock) as ReturnType<typeof readFakeSafe>)[1][0]![0]).toBe(last);
            }),
            fuzz(200),
        );
    });

    const lockRequest = fc.oneof(
        { weight: 6, arbitrary: fc.record({ kind: fc.constant('type' as const), editor: fc.constantFrom(0, 1), field: fc.constantFrom('title', 'notes'), text: fc.stringMatching(/^[a-z]{1,5}$/) }) },
        { weight: 2, arbitrary: fc.record({ kind: fc.constant('save' as const), editor: fc.constantFrom(0, 1) }) },
        { weight: 2, arbitrary: fc.record({ kind: fc.constant('lock' as const) }) },
        { weight: 1, arbitrary: fc.record({ kind: fc.constant('disk' as const), fails: fc.boolean() }) },
        { weight: 4, arbitrary: fc.record({ kind: fc.constant('pause' as const) }) },
    );

    it('a lock saves what is typed in the editors until they close, and stays open when it cannot', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.constantFrom('manual' as const, 'idle' as const), fc.array(lockRequest, { minLength: 1, maxLength: 14 }), async (s, reason, requests) => {
                const session = await newSession();
                await session.setSafePath(MINE);
                const { entries } = openSampleSafe(session, 'Mine', MINE);
                wireEditors(session);
                await openEditors(session, entries);
                const panels = [...fake.panels];

                fake.wait = () => s.schedule(Promise.resolve());
                const typed = entries.map((_, i) => ({ title: `start ${i}`, notes: '' }));
                const running: Promise<unknown>[] = [];
                for (const r of requests) {
                    if (r.kind === 'pause') { await letOneAnswer(s); continue; }
                    // A person is told when a lock they asked for cannot save. An idle lock closes all the same, so its disk works here.
                    if (r.kind === 'disk') { if (reason === 'manual') { fake.fails = (operation) => r.fails && (operation === 'write' || operation === 'rename'); } continue; }
                    if (r.kind === 'lock') { running.push(session.lock(reason, true)); continue; }
                    const panel = panels[r.editor]!;
                    // An editor that closed with the lock takes no more typing
                    if (panel.disposed) { continue; }
                    if (r.kind === 'type') {
                        typed[r.editor]![r.field as 'title' | 'notes'] = r.text;
                        running.push(panel.receive({ type: 'updateField', field: r.field, value: r.text }));
                    } else {
                        running.push(panel.receive({ type: 'save' }));
                    }
                }
                await s.waitFor(Promise.all(running));
                fake.wait = async () => undefined;

                if (session.isUnlocked) {
                    // R-SAFE-1: not locked (never asked, or a save failed): the editors hold what was typed
                    for (const [i, p] of panels.entries()) {
                        expect(p.disposed).toBe(false);
                        p.posted.length = 0;
                        await p.receive({ type: 'ready' });
                        expect(p.posted.find((m) => m.type === 'entry')).toMatchObject({ view: typed[i] });
                    }
                    fake.fails = () => false;
                    await session.lock('manual', true);
                }
                // R-SAFE-4: locked, with everything that was typed in the file
                expect(session.isUnlocked).toBe(false);
                expect(panels.every((p) => p.disposed)).toBe(true);
                expect(readFakeSafe(MINE)[1]).toEqual(typed.map((t) => [t.title, t.notes]));
                expect([...fake.files.keys()]).toEqual([MINE]);
                session.dispose();
            }),
            fuzz(500),
        );
    });

    it('a lock a person asks for keeps the safe open when it cannot be saved; an idle lock closes it', async () => {
        for (const [reason, open] of [['manual', true], ['idle', false]] as const) {
            const session = await newSession();
            await session.setSafePath(MINE);
            openSampleSafe(session, 'Mine', MINE);
            fake.fails = (operation) => operation === 'write';
            await session.lock(reason, true);
            expect(session.isUnlocked).toBe(open);
            if (open) { expect(session.isDirty).toBe(true); }
            expect(fake.told.filter((t) => t.startsWith('error:'))).toHaveLength(1);
            session.dispose();
        }
    });
});
