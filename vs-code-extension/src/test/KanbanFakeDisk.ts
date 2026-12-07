/**
 * A file system in memory for the kanban tests, with the parts of the VS Code API the kanban
 * stores use. Every answer waits for `disk.wait`, which a test points at fast-check's scheduler
 * to decide the order in which the disk answers. Errors carry the `code` VS Code gives them.
 *
 * Use it from a test file with:
 *
 *   vi.mock('vscode', async () => (await import('./KanbanFakeDisk.js')).vscodeFake);
 */
export interface FakeDisk {
    files: Map<string, string>;
    dirs: Set<string>;
    /** Awaited before every answer. */
    wait: () => Promise<void>;
    /** Return true to make this operation on this path fail, as a disk that cannot be read or written does. */
    fails: (operation: string, path: string) => boolean;
    /** What the person was told. */
    told: string[];
    /** What a dialog answers: an input box, a question with buttons, a file picker. */
    answer: (kind: 'input' | 'question' | 'files', message: string) => unknown;
    /** The commands the code under test ran. */
    commands: unknown[][];
    /** The operation that is waiting for its answer, if one is. */
    waiting: { operation: string; path: string } | null;
    reset(): void;
    /** Write a file as another program does: at once, with its folders. */
    put(path: string, text: string): void;
    /** Delete a file as another program does. */
    remove(path: string): void;
    /** Move a file as another program does. */
    move(from: string, to: string): void;
}

function fsError(code: string, path: string): Error {
    return Object.assign(new Error(`${code}: ${path}`), { code });
}

function parents(path: string): string[] {
    const parts = path.split('/');
    return parts.slice(1, -1).map((_, i) => parts.slice(0, i + 2).join('/')).concat(parts.length > 1 ? [parts[0]!] : []);
}

export const disk: FakeDisk = {
    files: new Map(),
    dirs: new Set(),
    wait: async () => undefined,
    fails: () => false,
    told: [],
    waiting: null,
    answer: () => undefined,
    commands: [],
    reset() {
        this.waiting = null;
        this.answer = () => undefined;
        this.commands.length = 0;
        this.files.clear();
        this.dirs.clear();
        this.told.length = 0;
        this.wait = async () => undefined;
        this.fails = () => false;
    },
    put(path, text) {
        for (const dir of parents(path)) { this.dirs.add(dir); }
        this.files.set(path, text);
    },
    remove(path) {
        this.files.delete(path);
    },
    move(from, to) {
        const text = this.files.get(from);
        if (text === undefined) { throw fsError('FileNotFound', from); }
        this.files.delete(from);
        this.put(to, text);
    },
};

const under = (dir: string, paths: Iterable<string>) => [...paths].filter((p) => p.startsWith(`${dir}/`));

async function step<T>(operation: string, path: string, run: () => T): Promise<T> {
    disk.waiting = { operation, path };
    await disk.wait();
    disk.waiting = null;
    if (disk.fails(operation, path)) { throw fsError('Unavailable', path); }
    return run();
}

type U = { path: string };
const uri = (path: string) => ({ path, fsPath: path, scheme: 'file', authority: '', toString: () => path });

const fs = {
    readFile: (u: U) => step('read', u.path, () => {
        const text = disk.files.get(u.path);
        if (text === undefined) { throw fsError('FileNotFound', u.path); }
        return new TextEncoder().encode(text);
    }),
    writeFile: (u: U, bytes: Uint8Array) => step('write', u.path, () => {
        const dir = u.path.slice(0, u.path.lastIndexOf('/'));
        if (!disk.dirs.has(dir)) { throw fsError('FileNotFound', dir); }
        disk.files.set(u.path, new TextDecoder().decode(bytes));
    }),
    createDirectory: (u: U) => step('mkdir', u.path, () => {
        for (const dir of [...parents(`${u.path}/x`)]) { disk.dirs.add(dir); }
    }),
    delete: (u: U, options?: { recursive?: boolean }) => step('delete', u.path, () => {
        if (disk.files.delete(u.path)) { return; }
        if (!disk.dirs.has(u.path)) { throw fsError('FileNotFound', u.path); }
        const files = under(u.path, disk.files.keys());
        const dirs = under(u.path, disk.dirs);
        if (!options?.recursive && files.length + dirs.length > 0) { throw fsError('Unknown', u.path); }
        files.forEach((f) => disk.files.delete(f));
        dirs.forEach((d) => disk.dirs.delete(d));
        disk.dirs.delete(u.path);
    }),
    readDirectory: (u: U) => step('list', u.path, () => {
        if (!disk.dirs.has(u.path)) { throw fsError('FileNotFound', u.path); }
        const names = new Map<string, number>();
        for (const d of under(u.path, disk.dirs)) { names.set(d.slice(u.path.length + 1).split('/')[0]!, 2); }
        for (const f of under(u.path, disk.files.keys())) {
            const rest = f.slice(u.path.length + 1).split('/');
            if (rest.length === 1) { names.set(rest[0]!, 1); }
        }
        return [...names];
    }),
    rename: (from: U, to: U, options?: { overwrite?: boolean }) => step('rename', from.path, () => {
        const isFile = disk.files.has(from.path);
        if (!isFile && !disk.dirs.has(from.path)) { throw fsError('FileNotFound', from.path); }
        if ((disk.files.has(to.path) || disk.dirs.has(to.path)) && !options?.overwrite) { throw fsError('FileExists', to.path); }
        if (isFile) { disk.move(from.path, to.path); return; }
        for (const f of under(from.path, [...disk.files.keys()])) {
            disk.files.set(to.path + f.slice(from.path.length), disk.files.get(f)!);
            disk.files.delete(f);
        }
        for (const d of under(from.path, [...disk.dirs])) { disk.dirs.add(to.path + d.slice(from.path.length)); disk.dirs.delete(d); }
        disk.dirs.delete(from.path);
        disk.dirs.add(to.path);
    }),
    copy: (from: U, to: U) => step('copy', from.path, () => {
        const text = disk.files.get(from.path);
        if (text === undefined) { throw fsError('FileNotFound', from.path); }
        disk.put(to.path, text);
    }),
    stat: (u: U) => step('stat', u.path, () => {
        if (disk.files.has(u.path)) { return { type: 1, size: disk.files.get(u.path)!.length }; }
        if (disk.dirs.has(u.path)) { return { type: 2, size: 0 }; }
        throw fsError('FileNotFound', u.path);
    }),
};

class EventEmitter<T> {
    private listeners: ((e: T) => void)[] = [];
    event = (listener: (e: T) => void) => {
        this.listeners.push(listener);
        return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    };
    fire(e: T) { for (const l of [...this.listeners]) { l(e); } }
    dispose() { this.listeners = []; }
}

const watcher = () => ({ onDidChange: () => ({ dispose() { } }), onDidCreate: () => ({ dispose() { } }), onDidDelete: () => ({ dispose() { } }), dispose() { } });

export const vscodeFake = {
    Uri: { file: uri, joinPath: (base: U, ...parts: string[]) => uri([base.path, ...parts].filter(Boolean).join('/')) },
    FileType: { File: 1, Directory: 2 },
    ViewColumn: { One: 1, Active: -1 },
    EventEmitter,
    RelativePattern: class { constructor(readonly base: unknown, readonly pattern: string) { } },
    workspace: {
        fs,
        createFileSystemWatcher: watcher,
        getConfiguration: () => ({ get: (_name: string, fallback: unknown) => fallback }),
        openTextDocument: async (u: U) => ({ uri: u }),
    },
    window: {
        showErrorMessage: async (message: string) => { disk.told.push(message); return undefined; },
        showWarningMessage: async (message: string, options?: { modal?: boolean }) => {
            if (options?.modal) { return disk.answer('question', message); }
            disk.told.push(message);
            return undefined;
        },
        showInputBox: async (options: { prompt?: string }) => disk.answer('input', options.prompt ?? ''),
        showOpenDialog: async (options: { title?: string }) => disk.answer('files', options.title ?? ''),
        showTextDocument: async () => undefined,
    },
    commands: { executeCommand: async (...args: unknown[]) => { disk.commands.push(args); } },
};

/** The folder the stores under test work in. */
export const KANBAN = uri('kanban');
