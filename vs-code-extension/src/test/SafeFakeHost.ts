/**
 * A stand-in for VS Code for the password safe's tests: files in memory, the editor panels the
 * code opens, what the person was told and what they answer, the clipboard and the settings.
 * Every answer of the disk waits for `fake.wait`, which a test points at fast-check's scheduler.
 *
 *   vi.mock('vscode', async () => (await import('./SafeFakeHost.js')).vscodeFake);
 *   vi.mock('../SafeService', async () => (await import('./SafeFakeHost.js')).fakeEncryption(await vi.importActual('../SafeService.js')));
 */
import type * as kdbxweb from 'kdbxweb';

type Posted = { type: string; [k: string]: unknown };
export interface FakePanel {
    receive: (message: unknown) => Promise<void>;
    posted: Posted[];
    disposed: boolean;
    dispose: () => void;
}

export const fake = {
    files: new Map<string, string>(),
    /** Awaited before every answer of the disk and of the encryption. */
    wait: async (): Promise<void> => undefined,
    /** Return true to make this operation on this path fail. */
    fails: (_operation: string, _path: string): boolean => false,
    /** Every write, rename and delete, in order, for tests of how a file is replaced. */
    log: [] as string[],
    panels: [] as FakePanel[],
    /** What the person was told: `error: …`, `warning: …`, `info: …`. */
    told: [] as string[],
    /** What a question with buttons, an input box, a save or an open dialog answers. */
    answer: (_kind: 'question' | 'input' | 'save' | 'open', _message: string): unknown => undefined,
    clipboard: '',
    settings: {} as Record<string, unknown>,
    reset(): void {
        this.files.clear();
        this.log.length = 0;
        this.panels.length = 0;
        this.told.length = 0;
        this.wait = async () => undefined;
        this.fails = () => false;
        this.answer = () => undefined;
        this.clipboard = '';
        this.settings = {};
    },
};

function fsError(code: string, path: string): Error {
    return Object.assign(new Error(`${code}: ${path}`), { code });
}

async function step<T>(operation: string, path: string, run: () => T): Promise<T> {
    await fake.wait();
    if (fake.fails(operation, path)) { throw fsError('Unavailable', path); }
    return run();
}

type U = { fsPath: string };
const uri = (path: string) => ({ fsPath: path, path, toString: () => path });

class EventEmitter<T> {
    private listeners: ((e: T) => void)[] = [];
    event = (f: (e: T) => void) => { this.listeners.push(f); return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== f); } }; };
    fire(e: T) { for (const l of [...this.listeners]) { l(e); } }
    dispose() { this.listeners = []; }
}

export const vscodeFake = {
    EventEmitter,
    ViewColumn: { Active: 1 },
    Uri: { file: uri, joinPath: (base: U, ...rest: string[]) => uri([base.fsPath, ...rest].join('/')) },
    workspace: {
        getConfiguration: () => ({ get: (name: string, fallback: unknown) => fake.settings[name] ?? fallback }),
        fs: {
            readFile: (u: U) => step('read', u.fsPath, () => {
                const text = fake.files.get(u.fsPath);
                if (text === undefined) { throw fsError('FileNotFound', u.fsPath); }
                return new Uint8Array(Buffer.from(text, 'utf-8'));
            }),
            writeFile: (u: U, bytes: Uint8Array) => step('write', u.fsPath, () => {
                fake.log.push(`write ${u.fsPath}`);
                fake.files.set(u.fsPath, Buffer.from(bytes).toString('utf-8'));
            }),
            rename: (from: U, to: U, options?: { overwrite?: boolean }) => step('rename', to.fsPath, () => {
                const text = fake.files.get(from.fsPath);
                if (text === undefined) { throw fsError('FileNotFound', from.fsPath); }
                if (fake.files.has(to.fsPath) && !options?.overwrite) { throw fsError('FileExists', to.fsPath); }
                fake.log.push(`rename ${from.fsPath} -> ${to.fsPath}`);
                fake.files.delete(from.fsPath);
                fake.files.set(to.fsPath, text);
            }),
            delete: (u: U) => step('delete', u.fsPath, () => {
                if (!fake.files.delete(u.fsPath)) { throw fsError('FileNotFound', u.fsPath); }
                fake.log.push(`delete ${u.fsPath}`);
            }),
            stat: (u: U) => step('stat', u.fsPath, () => {
                const text = fake.files.get(u.fsPath);
                if (text === undefined) { throw fsError('FileNotFound', u.fsPath); }
                return { size: text.length };
            }),
        },
    },
    env: {
        clipboard: {
            readText: async () => fake.clipboard,
            writeText: async (text: string) => { fake.clipboard = text; },
        },
    },
    window: {
        showInformationMessage: async (message: string) => { fake.told.push(`info: ${message}`); return undefined; },
        showErrorMessage: async (message: string) => { fake.told.push(`error: ${message}`); return undefined; },
        showWarningMessage: async (message: string, options?: unknown) => {
            if (typeof options === 'object' && options !== null && (options as { modal?: boolean }).modal) { return fake.answer('question', message); }
            fake.told.push(`warning: ${message}`);
            return undefined;
        },
        showInputBox: async (options: { prompt?: string }) => fake.answer('input', options.prompt ?? ''),
        showSaveDialog: async (options: { title?: string }) => fake.answer('save', options.title ?? ''),
        showOpenDialog: async (options: { openLabel?: string }) => fake.answer('open', options.openLabel ?? ''),
        withProgress: async (_options: unknown, task: () => Promise<unknown>) => task(),
        createWebviewPanel: () => {
            const posted: Posted[] = [];
            let closed: (() => void) | undefined;
            const panel: FakePanel = { receive: async () => undefined, posted, disposed: false, dispose: () => { if (!panel.disposed) { panel.disposed = true; closed?.(); } } };
            fake.panels.push(panel);
            return {
                title: '',
                reveal() { },
                dispose: panel.dispose,
                onDidDispose: (f: () => void) => { closed = f; return { dispose() { } }; },
                webview: {
                    html: '', cspSource: 'x', asWebviewUri: (u: unknown) => u,
                    onDidReceiveMessage: (f: (m: unknown) => Promise<void>) => { panel.receive = f; return { dispose() { } }; },
                    postMessage: async (m: Posted) => { if (!panel.disposed) { posted.push(m); } return true; },
                },
            };
        },
    },
};

type SafeService = typeof import('../SafeService.js');

/** What a fake safe file holds: the safe's name, each entry's title and notes, and each entry's attachment names. */
export type FakeSafeFile = [name: string, entries: [title: string, notes: string][], attachments: string[][]];
export const readFakeSafe = (path: string): FakeSafeFile => JSON.parse(fake.files.get(path)!) as FakeSafeFile;

/**
 * SafeService with its encryption replaced: a safe is written as the text of its titles, notes
 * and attachment names. As kdbxweb does, the fields are read one tick after the save is asked
 * for, and the attachments when the (slow) key derivation is done.
 */
export function fakeEncryption(actual: SafeService): SafeService {
    return {
        ...actual,
        saveSafe: async (db: kdbxweb.Kdbx) => {
            await Promise.resolve();
            const entries = db.getDefaultGroup().entries;
            const fields = entries.map((e) => [actual.fieldTextOf(e.fields.get('Title')), actual.fieldTextOf(e.fields.get('Notes'))]);
            await fake.wait();
            if (fake.fails('encrypt', '')) { throw new Error('encryption failed'); }
            const attachments = entries.map((e) => [...e.binaries.keys()].sort());
            return new Uint8Array(Buffer.from(JSON.stringify([db.meta.name, fields, attachments]), 'utf-8'));
        },
    };
}

/** A session with nothing stored, as a workspace that never had a safe. */
export async function newSession() {
    fake.reset();
    const { SafeSessionService } = await import('../SafeSessionService.js');
    const state = new Map<string, unknown>();
    const memento = { get: (k: string, d?: unknown) => state.get(k) ?? d, update: async (k: string, v: unknown) => void state.set(k, v) };
    const logged: string[] = [];
    const log = { info: (_tag: string, m: string) => void logged.push(m), warn: (_tag: string, m: string) => void logged.push(m), error: (_tag: string, m: string) => void logged.push(m) };
    const session = new SafeSessionService({ workspaceState: memento, globalState: memento } as never, log as never);
    return Object.assign(session, { logged });
}
