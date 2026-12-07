import * as vscode from 'vscode';
import { parse, stringify } from 'yaml';
import type { BoardConfig } from './KanbanTypes.js';
import { DEFAULT_BOARD_CONFIG, slugifyLane, slugifyBoard, RESERVED_LANES, ASSETS_DIR } from './KanbanTypes.js';
import type { LogService } from './LogService.js';
import { NO_OP_LOGGER } from './LogService.js';
import { KanbanQueue, KanbanError, isNotFound, errorDetail } from './KanbanQueue.js';

const CONFIG_FILE = 'board.yaml';

const defaults = (name = ''): BoardConfig => ({ ...DEFAULT_BOARD_CONFIG, lanes: [...DEFAULT_BOARD_CONFIG.lanes], name });

/** A board's board.yaml is there and cannot be read as a board's settings. It is never written over. */
export class BoardConfigUnreadableError extends KanbanError {
    constructor(slug: string, why: string) {
        super(`The settings file of the kanban board "${slug}" (board.yaml) cannot be read, so nothing was saved to it. ${why} Correct the file, then try again.`);
        this.name = 'BoardConfigUnreadableError';
    }
}

/**
 * The settings of the selected board, kept in its board.yaml.
 *
 * Every change reads the file, changes what it read, and writes it, in the kanban folder's
 * queue (KanbanQueue): the file is also written by hand, by a sync client and by git, and what
 * is in memory may be older than the file. A file that is there and cannot be read is an error
 * told to the person: the defaults are never saved over it.
 */
export class KanbanBoardConfigStore {
    private config: BoardConfig = defaults();
    private boardSlug: string = '';
    private readonly kanbanUri: vscode.Uri;
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChange = this._onDidChange.event;
    private readonly logger: LogService;

    constructor(kanbanRootUri: vscode.Uri, logger?: LogService) {
        this.kanbanUri = kanbanRootUri;
        this.logger = logger ?? NO_OP_LOGGER;
    }

    /** The current board slug. */
    get currentBoard(): string {
        return this.boardSlug;
    }

    private configUriOf(slug: string): vscode.Uri {
        return vscode.Uri.joinPath(this.kanbanUri, slug, CONFIG_FILE);
    }

    /** Run `operation` after every file operation asked for in this kanban folder before it. */
    private enqueue<T>(operation: () => Promise<T>): Promise<T> {
        return KanbanQueue.of(this.kanbanUri).run(operation);
    }

    /**
     * Read a board's settings from its board.yaml. A board with no file yet, or an empty one,
     * has the defaults. Throws BoardConfigUnreadableError when the file is there and is not a
     * board's settings, and the disk's own error when the file cannot be read at all.
     */
    private async read(slug: string): Promise<BoardConfig> {
        let text: string;
        try {
            text = new TextDecoder().decode(await vscode.workspace.fs.readFile(this.configUriOf(slug)));
        } catch (err) {
            if (isNotFound(err)) { return defaults(); }
            throw err;
        }
        let loaded: unknown;
        try {
            loaded = parse(text);
        } catch (err) {
            this.logger.error('kanbanConfig', `board.yaml of "${slug}" does not parse: ${errorDetail(err)}`);
            throw new BoardConfigUnreadableError(slug, 'It is not valid YAML: it may hold the marks of a merge conflict.');
        }
        if (loaded === null || loaded === undefined) { return defaults(); }
        if (typeof loaded !== 'object' || Array.isArray(loaded)) {
            throw new BoardConfigUnreadableError(slug, 'It does not hold a name and a list of lanes.');
        }
        const data = loaded as Record<string, unknown>;
        const list = (key: string): string[] | undefined => {
            const value = data[key];
            if (value === undefined || value === null) { return undefined; }
            if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' || typeof item === 'number')) {
                throw new BoardConfigUnreadableError(slug, `Its "${key}" is not a list of names.`);
            }
            return value.map(String);
        };
        const config: BoardConfig = {
            name: typeof data.name === 'string' || typeof data.name === 'number' ? String(data.name) : '',
            lanes: list('lanes') ?? [...DEFAULT_BOARD_CONFIG.lanes],
        };
        const users = list('users');
        const labels = list('labels');
        if (users) { config.users = users; }
        if (labels) { config.labels = labels; }
        return config;
    }

    private async write(slug: string, config: BoardConfig): Promise<void> {
        const content = new TextEncoder().encode(stringify(config, { lineWidth: 0 }));
        await vscode.workspace.fs.writeFile(this.configUriOf(slug), content);
    }

    /** Select a board and load its config. */
    selectBoard(slug: string): Promise<void> {
        return this.enqueue(() => this.load(slug));
    }

    /** Read the selected board's settings again: its file may have been changed outside. */
    reload(): Promise<void> {
        return this.enqueue(() => this.load(this.boardSlug));
    }

    /**
     * Load a board's settings and make it the selected board. The settings shown stay the last
     * board's until the new ones are read. When the file cannot be read the board is shown with
     * the default lanes, the person is told, and every change is refused until the file is right.
     */
    private async load(slug: string): Promise<void> {
        let config = defaults();
        if (slug) {
            try {
                config = await this.read(slug);
                config.name ||= slug;
                this.logger.info('kanbanConfig', `Loaded config for board "${slug}" with ${config.lanes.length} lanes`);
            } catch (err) {
                config = defaults(slug);
                this.logger.error('kanbanConfig', `Could not read board.yaml of "${slug}": ${errorDetail(err)}`);
                void vscode.window.showErrorMessage(err instanceof BoardConfigUnreadableError
                    ? `AS Notes: ${err.message.replace('so nothing was saved to it', 'so the board is shown with the default lanes')}`
                    : `AS Notes: The settings file of the kanban board "${slug}" (board.yaml) could not be read, so the board is shown with the default lanes. Nothing is saved to the file until it can be read.`);
            }
        }
        this.boardSlug = slug;
        this.config = config;
        this._onDidChange.fire();
    }

    /**
     * Change the selected board's settings: read its file, change what was read, write it.
     * `apply` returns false when there is nothing to change.
     */
    private change(apply: (config: BoardConfig) => boolean | void): Promise<void> {
        return this.enqueue(async () => {
            const slug = this.boardSlug;
            if (!slug) { return; }
            const config = await this.read(slug);
            config.name ||= this.config.name || slug;
            const changed = apply(config) !== false;
            if (changed) { await this.write(slug, config); }
            this.config = config;
            this._onDidChange.fire();
        });
    }

    /**
     * Create a new board: directory, lane subdirectories, assets directory, and board.yaml.
     * Returns the slugified board name.
     */
    createBoard(name: string): Promise<string> {
        return this.enqueue(async () => {
            const slug = slugifyBoard(name);
            if (!slug) { throw new Error('Invalid board name'); }

            if ((await this.listBoards()).includes(slug)) {
                throw new Error(`A board named "${slug}" already exists`);
            }

            const boardDir = vscode.Uri.joinPath(this.kanbanUri, slug);
            await vscode.workspace.fs.createDirectory(boardDir);

            // Create lane directories
            const lanes = [...DEFAULT_BOARD_CONFIG.lanes];
            for (const lane of lanes) {
                await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(boardDir, lane));
            }

            // Create assets directory
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(boardDir, ASSETS_DIR));

            await this.write(slug, { name, lanes });

            this.logger.info('kanbanConfig', `Created board "${name}" (${slug})`);
            return slug;
        });
    }

    /** Rename a board: rename directory and update board.yaml name. */
    renameBoard(oldSlug: string, newName: string): Promise<string> {
        return this.enqueue(async () => {
            const newSlug = slugifyBoard(newName);
            if (!newSlug) { throw new Error('Invalid board name'); }
            // Before anything is renamed: a file that cannot be read stays where and as it is
            const config = await this.read(oldSlug);
            config.name = newName;

            if (newSlug !== oldSlug) {
                const oldDir = vscode.Uri.joinPath(this.kanbanUri, oldSlug);
                const newDir = vscode.Uri.joinPath(this.kanbanUri, newSlug);
                await vscode.workspace.fs.rename(oldDir, newDir, { overwrite: false });
                // The cards went with the folder: writes asked for before now go to the new one
                KanbanQueue.of(this.kanbanUri).cards?.boardRenamed(oldSlug, newSlug);
            }
            await this.write(newSlug, config);

            // If this was the active board, update the slug
            if (this.boardSlug === oldSlug) {
                this.boardSlug = newSlug;
                this.config = config;
                this._onDidChange.fire();
            }

            this.logger.info('kanbanConfig', `Renamed board "${oldSlug}" → "${newSlug}"`);
            return newSlug;
        });
    }

    /** Delete a board and all its contents. */
    deleteBoard(slug: string): Promise<void> {
        return this.enqueue(async () => {
            const boardDir = vscode.Uri.joinPath(this.kanbanUri, slug);
            await vscode.workspace.fs.delete(boardDir, { recursive: true });
            // A card write asked for before now must not make the folder again
            KanbanQueue.of(this.kanbanUri).cards?.boardDeleted(slug);

            if (this.boardSlug === slug) {
                this.boardSlug = '';
                this.config = defaults();
                this._onDidChange.fire();
            }

            this.logger.info('kanbanConfig', `Deleted board "${slug}"`);
        });
    }

    /** List all board slugs under kanban/. */
    async listBoards(): Promise<string[]> {
        const boards: string[] = [];
        try {
            const entries = await vscode.workspace.fs.readDirectory(this.kanbanUri);
            for (const [name, type] of entries) {
                if (type === vscode.FileType.Directory) {
                    boards.push(name);
                }
            }
        } catch {
            // kanban/ may not exist
        }
        return boards;
    }

    /** List all boards with display names (reads each board.yaml). */
    async listBoardsWithNames(): Promise<{ slug: string; name: string }[]> {
        const slugs = await this.listBoards();
        const results: { slug: string; name: string }[] = [];
        for (const slug of slugs) {
            let displayName = slug;
            try {
                const content = await vscode.workspace.fs.readFile(this.configUriOf(slug));
                const loaded = parse(new TextDecoder().decode(content)) as BoardConfig | null;
                if (typeof loaded?.name === 'string' && loaded.name) { displayName = loaded.name; }
            } catch { /* a board is listed by its folder's name when its settings cannot be read */ }
            results.push({ slug, name: displayName });
        }
        return results;
    }

    get(): BoardConfig {
        return this.config;
    }

    addUser(name: string): Promise<void> {
        return this.change((config) => {
            if ((config.users ?? []).includes(name)) { return false; }
            config.users = [...(config.users ?? []), name];
        });
    }

    addLabel(name: string): Promise<void> {
        return this.change((config) => {
            if ((config.labels ?? []).includes(name)) { return false; }
            config.labels = [...(config.labels ?? []), name];
        });
    }

    /** Add a lane at the end of the board. */
    addLane(slug: string): Promise<void> {
        return this.change((config) => {
            if (config.lanes.includes(slug)) { throw new KanbanError(`A lane named "${slug}" already exists.`); }
            config.lanes.push(slug);
        });
    }

    /** Take a lane off the board. Its cards and folder are the card store's. */
    removeLane(slug: string): Promise<void> {
        return this.change((config) => {
            if (!config.lanes.includes(slug)) { return false; }
            config.lanes = config.lanes.filter((lane) => lane !== slug);
        });
    }

    /** Give a lane another name, in its place on the board. */
    renameLane(oldSlug: string, newSlug: string): Promise<void> {
        return this.change((config) => {
            if (config.lanes.includes(newSlug)) { throw new KanbanError(`A lane named "${newSlug}" already exists.`); }
            const at = config.lanes.indexOf(oldSlug);
            if (at === -1) { config.lanes.push(newSlug); } else { config.lanes[at] = newSlug; }
        });
    }

    /** Move a lane to the place of another. */
    moveLane(source: string, target: string): Promise<void> {
        return this.change((config) => {
            const from = config.lanes.indexOf(source);
            const to = config.lanes.indexOf(target);
            if (from === -1 || to === -1 || from === to) { return false; }
            const [moved] = config.lanes.splice(from, 1);
            config.lanes.splice(to, 0, moved!);
        });
    }

    /** Reconcile board.yaml lanes with actual directories on disk. */
    reconcileWithDirectories(dirs: string[]): Promise<void> {
        return this.change((config) => {
            let changed = false;
            for (const dir of dirs) {
                if (RESERVED_LANES.includes(dir) || dir === ASSETS_DIR) { continue; }
                const slug = slugifyLane(dir);
                if (!slug) { continue; }
                if (!config.lanes.includes(slug)) {
                    config.lanes.push(slug);
                    changed = true;
                    this.logger.info('kanbanConfig', `Added discovered lane: ${slug}`);
                }
            }
            return changed;
        });
    }

    /** Scan card metadata and add unknown assignees/labels to config. */
    reconcileMetadata(cards: Array<{ assignee?: string; labels?: string[] }>): Promise<void> {
        return this.change((config) => {
            const users = new Set(config.users ?? []);
            const labels = new Set(config.labels ?? []);
            const before = users.size + labels.size;
            for (const card of cards) {
                if (card.assignee) { users.add(card.assignee); }
                for (const label of card.labels ?? []) { labels.add(label); }
            }
            if (users.size + labels.size === before) { return false; }
            config.users = [...users];
            config.labels = [...labels];
            this.logger.info('kanbanConfig', 'Reconciled metadata — added missing users/labels');
        });
    }

    /** Ensure lane directories exist for all configured lanes. */
    async ensureLaneDirectories(): Promise<void> {
        if (!this.boardSlug) { return; }
        for (const lane of this.config.lanes) {
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.kanbanUri, this.boardSlug, lane));
        }
    }

    /** Reset to empty state (no board selected). */
    clear(): void {
        this.boardSlug = '';
        this.config = defaults();
        this._onDidChange.fire();
    }
}
