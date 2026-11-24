import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

/**
 * Saving the password safe while a person goes on working: typing during a save, saving from
 * two editors, locking, and pointing AS Notes at another safe file. fast-check's scheduler
 * decides when the (slow) encryption and the disk answer. The rules:
 *
 *   R-SAFE-1  What was typed is in the editor, or on disk, at the end: a save never drops text
 *             typed while it ran.
 *   R-SAFE-2  When nothing is being saved and nothing is marked unsaved, the file holds the
 *             newest state, whatever order the writes finish in.
 *   R-SAFE-3  A safe is only ever written to the file it was opened from.
 *
 * Modelled in spec/safe-save. Encryption is replaced by writing the titles as text.
 *
 * Fixed seed and run count. `SAFE_FUZZ_RUNS` and `SAFE_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.SAFE_FUZZ_SEED;
    return { numRuns: Number(process.env.SAFE_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261124 : Number(seed) };
}

const fake = vi.hoisted(() => ({
    files: new Map<string, string>(),
    wait: async (): Promise<void> => undefined,
    failWrites: false,
    panels: [] as { receive: (m: unknown) => Promise<void>; posted: { type: string; [k: string]: unknown }[]; dispose: () => void }[],
}));

vi.mock('vscode', () => {
    class EventEmitter<T> {
        private listeners: ((e: T) => void)[] = [];
        event = (f: (e: T) => void) => { this.listeners.push(f); return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== f); } }; };
        fire(e: T) { for (const l of [...this.listeners]) { l(e); } }
        dispose() { this.listeners = []; }
    }
    const uri = (path: string) => ({ fsPath: path, toString: () => path });
    return {
        EventEmitter,
        ViewColumn: { Active: 1 },
        Uri: { file: uri, joinPath: (base: { fsPath: string }, ...rest: string[]) => uri([base.fsPath, ...rest].join('/')) },
        workspace: {
            getConfiguration: () => ({ get: (_: string, d: unknown) => d }),
            fs: {
                writeFile: async (u: { fsPath: string }, bytes: Uint8Array) => {
                    await fake.wait();
                    if (fake.failWrites) { throw new Error('disk full'); }
                    fake.files.set(u.fsPath, Buffer.from(bytes).toString('utf-8'));
                },
            },
        },
        window: {
            showInformationMessage: async () => undefined,
            showErrorMessage: async () => undefined,
            showWarningMessage: async () => undefined,
            createWebviewPanel: () => {
                const posted: { type: string }[] = [];
                let disposed: (() => void) | undefined;
                const panel = { receive: async (_: unknown) => undefined as void, posted, dispose: () => disposed?.() };
                fake.panels.push(panel);
                return {
                    title: '',
                    reveal() { },
                    dispose: () => disposed?.(),
                    onDidDispose: (f: () => void) => { disposed = f; return { dispose() { } }; },
                    webview: {
                        html: '', cspSource: 'x', asWebviewUri: (u: unknown) => u,
                        onDidReceiveMessage: (f: (m: unknown) => Promise<void>) => { panel.receive = f; return { dispose() { } }; },
                        postMessage: async (m: { type: string }) => { posted.push(m); return true; },
                    },
                };
            },
        },
    };
});

vi.mock('../SafeService', async () => {
    const actual = await vi.importActual<typeof import('../SafeService.js')>('../SafeService.js');
    return {
        ...actual,
        // The contents are read when encryption starts; the bytes come later
        saveSafe: async (db: Parameters<typeof actual.saveSafe>[0]) => {
            const text = JSON.stringify([db.meta.name, ...db.getDefaultGroup().entries.map((e) => [actual.fieldTextOf(e.fields.get('Title')), actual.fieldTextOf(e.fields.get('Notes'))])]);
            await fake.wait();
            return new Uint8Array(Buffer.from(text, 'utf-8'));
        },
    };
});

import { SafeEditorPanel } from '../SafeEditorPanel.js';
import { createSafe } from '../SafeService.js';
import { SafeSessionService } from '../SafeSessionService.js';

function newSession() {
    fake.files.clear();
    fake.panels.length = 0;
    fake.failWrites = false;
    fake.wait = async () => undefined;
    const state = new Map<string, unknown>();
    const memento = { get: (k: string, d?: unknown) => state.get(k) ?? d, update: async (k: string, v: unknown) => void state.set(k, v) };
    const session = new SafeSessionService({ workspaceState: memento, globalState: memento } as never, { info() { }, warn() { }, error() { } } as never);
    return session;
}

function openSampleSafe(session: SafeSessionService, name: string, path: string) {
    const db = createSafe(name, 'sample password');
    const entries = [db.createEntry(db.getDefaultGroup()), db.createEntry(db.getDefaultGroup())];
    entries.forEach((e, i) => e.fields.set('Title', `start ${i}`));
    session.adopt(db, path, true);
    return { db, entries };
}

const request = fc.oneof(
    { weight: 5, arbitrary: fc.record({ kind: fc.constant('type' as const), editor: fc.constantFrom(0, 1), field: fc.constantFrom('title', 'notes'), text: fc.stringMatching(/^[a-z]{1,5}$/) }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('save' as const), editor: fc.constantFrom(0, 1) }) },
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
                const session = newSession();
                await session.setSafePath('/safes/mine.kdbx');
                const { entries } = openSampleSafe(session, 'Mine', '/safes/mine.kdbx');
                fake.files.set('/safes/other.kdbx', 'the other safe');
                for (const e of entries) SafeEditorPanel.open(e.uuid.id, session, { refresh() { } } as never, {} as never, { fsPath: '/ext' } as never);
                for (const p of fake.panels) await p.receive({ type: 'ready' });

                fake.wait = () => s.schedule(Promise.resolve());
                const typed = entries.map((_, i) => ({ title: `start ${i}`, notes: '' }));
                const running: Promise<unknown>[] = [];
                for (const r of requests) {
                    if (r.kind === 'type') {
                        typed[r.editor]![r.field as 'title' | 'notes'] = r.text;
                        running.push(fake.panels[r.editor]!.receive({ type: 'updateField', field: r.field, value: r.text }));
                    } else if (r.kind === 'save') {
                        running.push(fake.panels[r.editor]!.receive({ type: 'save' }));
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
                    expect(p.posted.find((m) => m.type === 'entry')).toMatchObject({ view: typed[i] });
                }
                // R-SAFE-2: nothing unsaved in an editor or the session means the file is current
                for (const p of fake.panels) await p.receive({ type: 'save' });
                expect(session.isDirty).toBe(false);
                expect(JSON.parse(fake.files.get('/safes/mine.kdbx')!)).toEqual(['Mine', ...typed.map((t) => [t.title, t.notes])]);
                // R-SAFE-3
                expect(fake.files.get('/safes/other.kdbx')).toBe('the other safe');
                SafeEditorPanel.closeAll();
                session.dispose();
            }),
            fuzz(300),
        );
    });

    it('a save that ends leaves the file current unless something is still marked unsaved', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.array(fc.constantFrom('change', 'save', 'pause'), { minLength: 1, maxLength: 12 }), async (s, steps) => {
                const session = newSession();
                await session.setSafePath('/safes/mine.kdbx');
                const { entries } = openSampleSafe(session, 'Mine', '/safes/mine.kdbx');
                fake.wait = () => s.schedule(Promise.resolve());
                const running: Promise<unknown>[] = [];
                let n = 0;
                for (const step of steps) {
                    if (step === 'change') { entries[0]!.fields.set('Title', `title ${++n}`); session.markDirty(); }
                    else if (step === 'save') { running.push(session.save()); }
                    else { await letOneAnswer(s); }
                }
                await s.waitFor(Promise.all(running));
                if (!session.isDirty) {
                    expect(JSON.parse(fake.files.get('/safes/mine.kdbx')!)[1][0]).toBe(n ? `title ${n}` : 'start 0');
                }
                session.dispose();
            }),
            fuzz(500),
        );
    });

    it('locking waits for a save in flight and writes changes made during it', async () => {
        await fc.assert(
            fc.asyncProperty(fc.scheduler(), fc.boolean(), fc.boolean(), fc.boolean(), async (s, saving, changeDuring, late) => {
                const session = newSession();
                await session.setSafePath('/safes/mine.kdbx');
                const { entries } = openSampleSafe(session, 'Mine', '/safes/mine.kdbx');
                fake.wait = () => s.schedule(Promise.resolve());
                const running: Promise<unknown>[] = [];
                if (saving) {
                    running.push(session.save());
                    await new Promise((resolve) => setImmediate(resolve)); // the save has started
                }
                if (changeDuring) { entries[0]!.fields.set('Title', 'changed'); session.markDirty(); }
                let atLock = '';
                const locked = session.lock('manual', true).then(() => { atLock = fake.files.get('/safes/mine.kdbx')!; });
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
                expect(JSON.parse(atLock)[1][0]).toBe(last);
            }),
            fuzz(200),
        );
    });

    it('a lock a person asks for keeps the safe open when it cannot be saved; an idle lock closes it', async () => {
        for (const [reason, open] of [['manual', true], ['idle', false]] as const) {
            const session = newSession();
            await session.setSafePath('/safes/mine.kdbx');
            openSampleSafe(session, 'Mine', '/safes/mine.kdbx');
            fake.failWrites = true;
            await session.lock(reason, true);
            expect(session.isUnlocked).toBe(open);
            if (open) { expect(session.isDirty).toBe(true); }
            session.dispose();
        }
    });
});
