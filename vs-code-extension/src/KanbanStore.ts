import * as vscode from 'vscode';
import { parse, stringify } from 'yaml';
import type { Card, Priority, CardEntryDisplay, AssetMeta } from './KanbanTypes.js';
import { RESERVED_LANES, ASSETS_DIR } from './KanbanTypes.js';
import type { LogService } from './LogService.js';
import { NO_OP_LOGGER } from './LogService.js';
import { KanbanQueue, KanbanError, isNotFound, errorDetail } from './KanbanQueue.js';
import type { BoardFolderListener } from './KanbanQueue.js';

/** A card's file as the store last read or wrote it: where it is, its text, and the card it holds. */
interface CardFile { lane: string; text: string; card: Card }

/** What a card's file holds of the card, other than `updated`, which every write sets. */
const FILE_FIELDS = ['title', 'created', 'description', 'priority', 'assignee', 'labels', 'dueDate', 'sortOrder', 'slug', 'waiting', 'assets'] as const;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const copyOf = (card: Card): Card => JSON.parse(JSON.stringify(card)) as Card;

/** The card's file is gone from every lane: it was deleted outside the board. */
export class KanbanCardGoneError extends KanbanError {
    constructor(title: string) {
        super(`The file of the card "${title}" was deleted outside the board, so the change was not saved.`);
        this.name = 'KanbanCardGoneError';
    }
}

export class KanbanStore implements BoardFolderListener {
    private cards: Map<string, Card> = new Map();
    private readonly kanbanUri: vscode.Uri;
    private boardSlug: string = '';
    /** Counts the boards selected, so a write asked for on one board is not made on the next. A rename keeps it. */
    private selection = 0;
    /**
     * Each card's file as it was last read or written. A person, a sync client or another
     * program may have changed the file since: a write compares the file with this first, and
     * keeps what changed outside.
     */
    private onDisk: Map<string, CardFile> = new Map();
    /** How many writes are asked for and not done, by card. A reload leaves what these cards were given here. */
    private readonly pending = new Map<string, number>();
    /** Cards whose deletion is asked for and not done. Nothing brings these back. */
    private readonly deleting = new Set<string>();
    private readonly queue: KanbanQueue;
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChange = this._onDidChange.event;
    private readonly logger: LogService;

    constructor(kanbanRootUri: vscode.Uri, logger?: LogService) {
        this.kanbanUri = kanbanRootUri;
        this.logger = logger ?? NO_OP_LOGGER;
        this.queue = KanbanQueue.start(kanbanRootUri);
        this.queue.cards = this;
    }

    /** The root URI for the kanban directory. */
    get kanbanRootUri(): vscode.Uri {
        return this.kanbanUri;
    }

    /** The current board slug. */
    get currentBoard(): string {
        return this.boardSlug;
    }

    /** URI for the current board directory. */
    private get boardUri(): vscode.Uri {
        return vscode.Uri.joinPath(this.kanbanUri, this.boardSlug);
    }

    /** URI for the assets directory in the current board. */
    private get assetsUri(): vscode.Uri {
        return vscode.Uri.joinPath(this.boardUri, ASSETS_DIR);
    }

    private cardUri(lane: string, id: string): vscode.Uri {
        return vscode.Uri.joinPath(this.boardUri, lane, `${id}.md`);
    }

    /**
     * Run `operation` after every operation asked for before it, in this folder's queue
     * (KanbanQueue). Each one reads a card file, waits, and writes: two at once could write a
     * card into two lanes, or drop a move that arrives while the board is being reloaded.
     */
    private enqueue<T>(operation: () => Promise<T>): Promise<T> {
        return this.queue.run(operation);
    }

    /** Set the active board and reload cards. */
    selectBoard(slug: string): Promise<void> {
        return this.enqueue(async () => {
            if (slug !== this.boardSlug) {
                this.cards = new Map();
                this.onDisk = new Map();
                this.selection++;
            }
            this.boardSlug = slug;
            await this.loadCards();
        });
    }

    /** Load all cards for the current board from disk. */
    reload(): Promise<void> {
        return this.enqueue(() => this.loadCards());
    }

    /** The board config store renamed the board's folder: the cards went with it. */
    boardRenamed(oldSlug: string, newSlug: string): void {
        if (this.boardSlug === oldSlug) { this.boardSlug = newSlug; }
    }

    /** The board config store deleted the board's folder, with its cards. */
    boardDeleted(slug: string): void {
        if (this.boardSlug !== slug) { return; }
        this.boardSlug = '';
        this.selection++;
        this.cards = new Map();
        this.onDisk = new Map();
        this._onDidChange.fire();
    }

    /** Say that part of the board cannot be read: the detail to the log, plain words to the person. */
    private tell(message: string, err: unknown): void {
        this.logger.error('kanbanStore', `${message} ${errorDetail(err)}`);
        void vscode.window.showErrorMessage(`AS Notes: ${message}`);
    }

    private async loadCards(): Promise<void> {
        // The cards stay readable until the new ones are all loaded
        const loaded = new Map<string, Card>();
        const files = new Map<string, CardFile>();
        if (!this.boardSlug) {
            this.cards = loaded;
            this.onDisk = files;
            this._onDidChange.fire();
            return;
        }
        let entries: [string, vscode.FileType][] = [];
        try {
            entries = await vscode.workspace.fs.readDirectory(this.boardUri);
        } catch (err) {
            if (!isNotFound(err)) {
                // The board stays as it was shown: an empty board would say the cards are gone
                this.tell(`The kanban board "${this.boardSlug}" could not be read. It is shown as it was last read.`, err);
                return;
            }
            // The board's folder is made with its first card
        }
        const unread: string[] = [];
        for (const [name, type] of entries) {
            if (type === vscode.FileType.Directory
                && !RESERVED_LANES.includes(name)
                && name !== ASSETS_DIR) {
                await this.loadCardsFromDirectory(name, loaded, files, unread);
            }
        }
        this.logger.info('kanbanStore', `Loaded ${loaded.size} cards for board "${this.boardSlug}"`);

        // A file that could not be read is still there: its card stays as it was
        for (const id of unread) {
            const card = this.cards.get(id);
            const file = this.onDisk.get(id);
            if (card && file && !loaded.has(id)) { loaded.set(id, card); files.set(id, file); }
        }
        // A card with a write to come keeps what it was given here, and takes what changed outside
        for (const id of this.pending.keys()) {
            const card = this.cards.get(id);
            if (!card) { continue; }
            const before = this.onDisk.get(id);
            const now = files.get(id);
            if (before && now) {
                KanbanStore.takeOutsideChanges(card, before, now);
            } else if (before) {
                files.set(id, before); // not in a lane now: the write looks for the file
            }
            loaded.set(id, card);
        }
        for (const id of this.deleting) { loaded.delete(id); files.delete(id); }
        this.cards = loaded;
        this.onDisk = files;
        this._onDidChange.fire();
    }

    private async loadCardsFromDirectory(lane: string, into: Map<string, Card>, files: Map<string, CardFile>, unread: string[]): Promise<void> {
        const dirUri = vscode.Uri.joinPath(this.boardUri, lane);
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(dirUri);
        } catch (err) {
            if (!isNotFound(err)) {
                this.logger.warn('kanbanStore', `Could not list lane "${lane}": ${errorDetail(err)}`);
                for (const [id, file] of this.onDisk) { if (file.lane === lane) { unread.push(id); } }
            }
            return;
        }
        for (const [name, type] of entries) {
            if (type === vscode.FileType.File && name.endsWith('.md') && name.startsWith('card_')) {
                const id = name.slice(0, -3); // strip .md
                let text: string;
                try {
                    text = new TextDecoder().decode(await vscode.workspace.fs.readFile(this.cardUri(lane, id)));
                } catch (err) {
                    if (!isNotFound(err)) {
                        this.logger.warn('kanbanStore', `Could not read card file ${lane}/${name}: ${errorDetail(err)}`);
                        unread.push(id);
                    }
                    continue;
                }
                const card = KanbanStore.deserialise(text);
                if (!card) {
                    this.logger.warn('kanbanStore', `${lane}/${name} is not a card: it has no front matter with a title`);
                    continue;
                }
                KanbanStore.place(card, id, lane);
                into.set(id, card);
                files.set(id, { lane, text, card: copyOf(card) });
            }
        }
    }

    /** Give a card read from a file what its place says about it: its id and its lane. */
    private static place(card: Card, id: string, lane: string): void {
        card.id = id;
        card.lane = lane;
        if (!card.slug) { card.slug = KanbanStore.extractSlugFromId(id); }
    }

    /**
     * Bring into `card` what changed in its file since `before` was read. A field the person
     * changed on the board since then keeps their value: it is the newer one.
     */
    private static takeOutsideChanges(card: Card, before: CardFile, now: CardFile): void {
        const fields = card as unknown as Record<string, unknown>;
        const read = before.card as unknown as Record<string, unknown>;
        const theirs = copyOf(now.card) as unknown as Record<string, unknown>;
        for (const field of FILE_FIELDS) {
            if (same(fields[field], read[field])) { fields[field] = theirs[field]; }
        }
        if (card.lane === before.lane) { card.lane = now.lane; }
        card.updated = now.card.updated;
        card.parsedEntries = now.card.parsedEntries;
    }

    /** List all board directory slugs under kanban/. */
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

    /** Return all lane directory names under the current board (excluding reserved/assets). */
    async getDirectories(): Promise<string[]> {
        const dirs: string[] = [];
        if (!this.boardSlug) { return dirs; }
        try {
            const entries = await vscode.workspace.fs.readDirectory(this.boardUri);
            for (const [name, type] of entries) {
                if (type === vscode.FileType.Directory
                    && !RESERVED_LANES.includes(name)
                    && name !== ASSETS_DIR) {
                    dirs.push(name);
                }
            }
        } catch {
            // directory may not exist
        }
        return dirs;
    }

    getAll(): Card[] {
        return Array.from(this.cards.values());
    }

    get(id: string): Card | undefined {
        return this.cards.get(id);
    }

    getCardUri(id: string): vscode.Uri {
        const lane = this.onDisk.get(id)?.lane ?? this.cards.get(id)?.lane ?? 'todo';
        return this.cardUri(lane, id);
    }

    /** Get the asset directory URI for a card. */
    getCardAssetsUri(id: string): vscode.Uri {
        return vscode.Uri.joinPath(this.assetsUri, id);
    }

    /**
     * Whether `name` names a file in a folder and nothing else. An attachment's name comes from
     * a card file, which anyone may have written: "../../Notes.md" must never reach a path.
     */
    static isPlainFileName(name: unknown): name is string {
        return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[/\\\u0000]/.test(name);
    }

    /** The file of one of a card's attachments. Refuses a name that is not a plain file name. */
    getAssetUri(cardId: string, filename: string): vscode.Uri {
        if (!KanbanStore.isPlainFileName(filename)) {
            throw new KanbanError(`"${String(filename)}" is not a file name, so no attachment was opened or removed.`);
        }
        return vscode.Uri.joinPath(this.getCardAssetsUri(cardId), filename);
    }

    /**
     * Run a change to a card's files. When it fails, the board shows the card as it is on disk
     * again, not as the change would have left it.
     */
    private async orShowDisk<T>(change: () => Promise<T>, settle: () => void = () => undefined): Promise<T> {
        try {
            const result = await change();
            settle();
            return result;
        } catch (err) {
            settle();
            await this.loadCards();
            throw err;
        }
    }

    /** Write a card. The board shows it at once; the file follows. */
    save(card: Card): Promise<void> {
        if (this.deleting.has(card.id)) { return Promise.resolve(); }
        this.cards.set(card.id, card);
        this.pending.set(card.id, (this.pending.get(card.id) ?? 0) + 1);
        // A board selected before the write runs is not the one the card is on
        const selection = this.selection;
        // A card with no file yet is a new one. One that has a file by now and none when the write runs was deleted.
        const isNew = !this.onDisk.has(card.id);
        const settle = () => {
            const left = this.pending.get(card.id)! - 1;
            if (left > 0) { this.pending.set(card.id, left); } else { this.pending.delete(card.id); }
        };
        return this.enqueue(() => this.orShowDisk(() => (selection === this.selection ? this.writeCard(card, isNew) : Promise.resolve()), settle));
    }

    /** Move a card to a lane, with any changes made to the object `get(id)` gave. */
    async moveCardToLane(id: string, newLane: string): Promise<void> {
        const card = this.cards.get(id);
        if (!card) { return; }
        card.lane = newLane;
        await this.save(card);
    }

    /** A card file's text, or undefined when there is no such file. Any other failure is thrown. */
    private async readCardFile(lane: string, id: string): Promise<string | undefined> {
        try {
            return new TextDecoder().decode(await vscode.workspace.fs.readFile(this.cardUri(lane, id)));
        } catch (err) {
            if (isNotFound(err)) { return undefined; }
            throw err;
        }
    }

    /** Look for a card's file in the board's other folders, the archive too: it may have been moved outside. */
    private async findCardFile(id: string, notIn: string): Promise<{ lane: string; text: string } | undefined> {
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(this.boardUri);
        } catch (err) {
            if (isNotFound(err)) { return undefined; }
            throw err;
        }
        for (const [lane, type] of entries) {
            if (type !== vscode.FileType.Directory || lane === ASSETS_DIR || lane === notIn) { continue; }
            const text = await this.readCardFile(lane, id);
            if (text !== undefined) { return { lane, text }; }
        }
        return undefined;
    }

    /**
     * The card's file as it is now, or undefined for a card that has none yet. Throws when the
     * file is gone, or holds something that is no longer a card.
     */
    private async currentFile(card: Card, isNew: boolean): Promise<CardFile | undefined> {
        const { id } = card;
        const known = this.onDisk.get(id);
        if (!known) {
            if (!isNew) {
                this.cards.delete(id);
                throw new KanbanCardGoneError(card.title);
            }
            if (await this.readCardFile(card.lane, id) !== undefined) {
                throw new KanbanError(`A card file named ${id}.md is already in "${card.lane}", so the new card was not saved.`);
            }
            return undefined;
        }
        let lane = known.lane;
        let text = await this.readCardFile(lane, id);
        if (text === undefined) {
            const moved = await this.findCardFile(id, lane);
            if (!moved) {
                this.cards.delete(id);
                this.onDisk.delete(id);
                throw new KanbanCardGoneError(card.title);
            }
            ({ lane, text } = moved);
        }
        if (text === known.text && lane === known.lane) { return known; }
        const now = KanbanStore.deserialise(text);
        if (!now) {
            throw new KanbanError(`The file of the card "${card.title}" was changed outside the board and can no longer be read as a card, so the change was not saved.`);
        }
        KanbanStore.place(now, id, lane);
        this.logger.info('kanbanStore', `Card ${id} changed outside the board: keeping what changed in the file`);
        return { lane, text, card: now };
    }

    private async writeCard(card: Card, isNew = false): Promise<void> {
        const { id } = card;
        if (this.deleting.has(id)) { return; }

        // Never older memory over a file that changed since it was read
        const known = this.onDisk.get(id);
        const file = await this.currentFile(card, isNew);
        if (file && known && file !== known) { KanbanStore.takeOutsideChanges(card, known, file); }
        card.updated = new Date().toISOString();

        const lane = card.lane;
        const newDir = vscode.Uri.joinPath(this.boardUri, lane);
        await vscode.workspace.fs.createDirectory(newDir);

        // The markdown body (entries) is the file's own: the board only shows it
        const body = file ? KanbanStore.extractMarkdownBody(file.text) : '';
        const parsed = KanbanStore.parseEntries(body);
        card.parsedEntries = parsed.length > 0 ? parsed : undefined;
        const text = KanbanStore.serialise(card, body, file && /^[^\n]*\r\n/.test(file.text) ? '\r\n' : '\n');
        // The card as it is written: it may be changed again on the board while the disk answers
        const written: CardFile = { lane, text, card: copyOf(card) };
        await vscode.workspace.fs.writeFile(this.cardUri(lane, id), new TextEncoder().encode(text));
        this.onDisk.set(id, written);

        if (file && file.lane !== lane) {
            try {
                await vscode.workspace.fs.delete(this.cardUri(file.lane, id));
            } catch (err) {
                if (!isNotFound(err)) { throw err; }
            }
            this.logger.info('kanbanStore', `Moved card ${id} from ${file.lane} to ${lane}`);
        } else {
            this.logger.info('kanbanStore', `Saved card ${id}`);
        }
        this._onDidChange.fire();
    }

    delete(id: string): Promise<void> {
        const card = this.cards.get(id);
        this.cards.delete(id);
        this.deleting.add(id);
        return this.enqueue(() => this.orShowDisk(() => this.removeCard(id, card), () => this.deleting.delete(id)));
    }

    private async removeCard(id: string, card: Card | undefined): Promise<void> {
        const lane = this.onDisk.get(id)?.lane ?? card?.lane ?? 'todo';
        try {
            await vscode.workspace.fs.delete(this.cardUri(lane, id));
            this.logger.info('kanbanStore', `Deleted card ${id}`);
        } catch (err) {
            if (!isNotFound(err)) { throw err; }
            // Moved to another lane outside: the card the person deleted is that file
            const moved = await this.findCardFile(id, lane);
            if (moved) { await vscode.workspace.fs.delete(this.cardUri(moved.lane, id)); }
        }
        this.onDisk.delete(id);

        // Delete associated assets directory
        try {
            await vscode.workspace.fs.delete(this.getCardAssetsUri(id), { recursive: true });
        } catch (err) {
            if (!isNotFound(err)) { throw err; }
        }

        this._onDidChange.fire();
    }

    /**
     * Rename a lane's folder, with the cards in it. Refuses when a folder of the new name holds
     * files: the cards of two folders must not be mixed, and no folder is written over.
     */
    renameLane(oldLane: string, newLane: string): Promise<void> {
        return this.enqueue(async () => {
            const oldDir = vscode.Uri.joinPath(this.boardUri, oldLane);
            const newDir = vscode.Uri.joinPath(this.boardUri, newLane);
            await this.removeFolderIfEmpty(newLane);
            try {
                await vscode.workspace.fs.rename(oldDir, newDir, { overwrite: false });
            } catch (err) {
                if (!isNotFound(err)) {
                    throw new KanbanError(`The lane was not renamed: its folder "${oldLane}" could not be renamed to "${newLane}". A folder of that name may already hold files.`, { cause: err });
                }
                // A lane with no card yet has no folder
                await vscode.workspace.fs.createDirectory(newDir);
            }
            for (const card of this.cards.values()) { if (card.lane === oldLane) { card.lane = newLane; } }
            for (const file of this.onDisk.values()) {
                if (file.lane === oldLane) { file.lane = newLane; file.card.lane = newLane; }
            }
            this.logger.info('kanbanStore', `Renamed lane ${oldLane} to ${newLane}`);
            this._onDidChange.fire();
        });
    }

    /** Remove the folder of a lane that was removed from the board, unless files are left in it. */
    removeLaneFolder(lane: string): Promise<void> {
        return this.enqueue(() => this.removeFolderIfEmpty(lane));
    }

    private async removeFolderIfEmpty(lane: string): Promise<void> {
        const dir = vscode.Uri.joinPath(this.boardUri, lane);
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(dir);
        } catch (err) {
            if (isNotFound(err)) { return; }
            throw err;
        }
        if (entries.length > 0) {
            this.logger.info('kanbanStore', `Left the folder "${lane}" in place: it holds ${entries.length} file(s)`);
            return;
        }
        await vscode.workspace.fs.delete(dir, { recursive: false });
    }

    createCard(title: string, lane: string): Card {
        const now = new Date();
        const id = KanbanStore.generateId(now, title);
        return {
            id,
            title,
            lane,
            created: now.toISOString(),
            updated: now.toISOString(),
            description: '',
            slug: KanbanStore.slugify(title),
        };
    }

    /** Copy a file into the card's asset directory and return metadata. */
    addAsset(cardId: string, sourceUri: vscode.Uri, addedBy?: string): Promise<AssetMeta | null> {
        return this.enqueue(() => this.orShowDisk(() => this.writeAsset(cardId, sourceUri, addedBy)));
    }

    private async writeAsset(cardId: string, sourceUri: vscode.Uri, addedBy?: string): Promise<AssetMeta | null> {
        const card = this.cards.get(cardId);
        if (!card) { return null; }

        const filename = sourceUri.path.split('/').pop() ?? '';
        const destUri = this.getAssetUri(cardId, filename);
        await vscode.workspace.fs.createDirectory(this.getCardAssetsUri(cardId));
        await vscode.workspace.fs.copy(sourceUri, destUri, { overwrite: true });

        const meta: AssetMeta = {
            filename,
            added: new Date().toISOString(),
            addedBy,
        };

        // Replace if same filename exists
        card.assets = [...(card.assets ?? []).filter((a) => a.filename !== filename), meta];

        await this.writeCard(card);
        return meta;
    }

    /** Remove an asset file and its YAML reference. */
    removeAsset(cardId: string, filename: string): Promise<void> {
        return this.enqueue(() => this.orShowDisk(() => this.deleteAsset(cardId, filename)));
    }

    private async deleteAsset(cardId: string, filename: string): Promise<void> {
        const card = this.cards.get(cardId);
        if (!card) { return; }

        const assetUri = this.getAssetUri(cardId, filename);
        try {
            await vscode.workspace.fs.delete(assetUri);
        } catch (err) {
            if (!isNotFound(err)) { throw err; }
        }

        if (card.assets) {
            const left = card.assets.filter((a) => a.filename !== filename);
            card.assets = left.length > 0 ? left : undefined;
        }
        await this.writeCard(card);
    }

    // ── Static helpers ─────────────────────────────────────────────────────

    static generateId(_date: Date, title: string): string {
        const uuid = Math.random().toString(36).slice(2, 8);
        const slug = KanbanStore.slugify(title);
        return slug ? `card_${slug}_${uuid}` : `card_${uuid}`;
    }

    static extractSlugFromId(id: string): string {
        const parts = id.split('_');
        if (parts.length < 2 || parts[0] !== 'card') { return ''; }
        // Last part is the uuid (6 chars), slug is everything between card_ and _uuid
        if (parts.length === 2) { return ''; } // card_<uuid> only, no slug
        return parts.slice(1, -1).join('_');
    }

    static slugify(title: string): string {
        return title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 50)
            .replace(/_+$/, '');
    }

    /** A front matter fence. An indented `---` is text, such as a line of a description. */
    private static isFence(line: string): boolean {
        return /^---\s*$/.test(line);
    }

    /**
     * Split a card file into its front matter and its body. The body is the file's own text
     * after the closing fence, with its line endings as they are. `yaml` is null when the file
     * does not open with a fence, and `closed` is false when the fence is never closed.
     */
    private static split(text: string): { yaml: string | null; body: string; closed: boolean } {
        const lines: string[] = [];
        const ends: number[] = [];
        const lineEnd = /\r?\n/g;
        let from = 0;
        for (let m = lineEnd.exec(text); m; m = lineEnd.exec(text)) {
            lines.push(text.slice(from, m.index));
            from = m.index + m[0].length;
            ends.push(from);
        }
        lines.push(text.slice(from));
        ends.push(text.length);

        if (!KanbanStore.isFence(lines[0]!)) { return { yaml: null, body: text, closed: true }; }
        for (let i = 1; i < lines.length; i++) {
            if (KanbanStore.isFence(lines[i]!)) {
                return { yaml: lines.slice(1, i).join('\n'), body: text.slice(ends[i]), closed: true };
            }
        }
        return { yaml: lines.slice(1).join('\n'), body: '', closed: false };
    }

    /**
     * Extract the markdown body (everything after the closing `---` of frontmatter), as it is
     * written. A card from before front matter fences is all YAML: it has no body.
     */
    static extractMarkdownBody(text: string): string {
        const { yaml, body } = KanbanStore.split(text);
        if (yaml === null && KanbanStore.deserialise(text)) { return ''; }
        return body;
    }

    /** Parse `## entry` headings from markdown body into CardEntryDisplay objects. */
    static parseEntries(body: string): CardEntryDisplay[] {
        const entries: CardEntryDisplay[] = [];
        const lines = body.split(/\r?\n/);
        const entryRe = /^##\s+entry(?:\s+(.*))?$/i;
        const dateRe = /^(\d{4}-\d{2}-\d{2})(?:\s+(.*))?$/;

        let current: { date?: string; title?: string; bodyLines: string[] } | null = null;

        for (const line of lines) {
            const m = entryRe.exec(line);
            if (m) {
                // Flush previous entry
                if (current) {
                    entries.push({
                        date: current.date,
                        title: current.title,
                        body: current.bodyLines.join('\n').trim(),
                    });
                }
                // Parse rest of heading
                const rest = (m[1] ?? '').trim();
                const dm = dateRe.exec(rest);
                if (dm) {
                    current = { date: dm[1], title: dm[2]?.trim() || undefined, bodyLines: [] };
                } else {
                    current = { date: undefined, title: rest || undefined, bodyLines: [] };
                }
            } else if (current) {
                current.bodyLines.push(line);
            }
        }
        // Flush last entry
        if (current) {
            entries.push({
                date: current.date,
                title: current.title,
                body: current.bodyLines.join('\n').trim(),
            });
        }
        return entries;
    }

    /** Serialise a card to markdown with YAML frontmatter, written with the line ending the file has. */
    static serialise(card: Card, existingBody: string = '', eol: '\n' | '\r\n' = '\n'): string {
        const data: Record<string, unknown> = {
            title: card.title,
            created: card.created,
            updated: card.updated,
        };
        if (card.description) { data.description = card.description; }
        if (card.priority && card.priority !== 'none') { data.priority = card.priority; }
        if (card.assignee) { data.assignee = card.assignee; }
        if (card.labels?.length) { data.labels = card.labels; }
        if (card.dueDate) { data.dueDate = card.dueDate; }
        if (card.sortOrder != null) { data.sortOrder = card.sortOrder; }
        if (card.slug) { data.slug = card.slug; }
        if (card.assets?.length) { data.assets = card.assets; }
        if (card.waiting) { data.waiting = card.waiting; }
        // No entries in frontmatter — they live in the markdown body
        const frontmatter = `---\n${stringify(data, { lineWidth: 0 })}---\n`;
        return `${eol === '\n' ? frontmatter : frontmatter.replace(/\n/g, eol)}${existingBody}`;
    }

    /** A value of a card file as text, or undefined when it is none: a list, a map or nothing. */
    private static text(value: unknown): string | undefined {
        if (typeof value === 'string') { return value; }
        return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : undefined;
    }

    /** The attachments a card file names, without those whose name is not a plain file name. */
    private static assets(value: unknown): AssetMeta[] | undefined {
        if (!Array.isArray(value)) { return undefined; }
        const assets: AssetMeta[] = [];
        for (const item of value as unknown[]) {
            const { filename, added, addedBy } = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
            if (!KanbanStore.isPlainFileName(filename)) { continue; }
            const by = KanbanStore.text(addedBy);
            assets.push({ filename, added: KanbanStore.text(added) ?? '', ...(by === undefined ? {} : { addedBy: by }) });
        }
        return assets.length > 0 ? assets : undefined;
    }

    /**
     * Deserialise a markdown file with YAML frontmatter into a Card. A card file is written by
     * hand too, so every field is given the type the board expects: `updated: 2026` is the text
     * "2026", and a value that cannot be one is left out.
     */
    static deserialise(text: string): Card | null {
        try {
            const { yaml, body, closed } = KanbanStore.split(text);
            if (!closed) { return null; } // No closing fence
            // No fence at all: pure YAML, from before cards had a body
            const data = parse(yaml ?? text) as Record<string, unknown> | null;
            if (!data || typeof data !== 'object' || typeof data.title !== 'string') { return null; }

            const parsedEntries = KanbanStore.parseEntries(yaml === null ? '' : body);
            const labels = Array.isArray(data.labels)
                ? (data.labels as unknown[]).map(KanbanStore.text).filter((l): l is string => l !== undefined && l !== '')
                : [];

            return {
                id: '',
                title: data.title,
                lane: '',
                created: KanbanStore.text(data.created) ?? new Date().toISOString(),
                updated: KanbanStore.text(data.updated) ?? new Date().toISOString(),
                description: KanbanStore.text(data.description) ?? '',
                priority: (KanbanStore.text(data.priority) as Priority | undefined) || undefined,
                assignee: KanbanStore.text(data.assignee) || undefined,
                labels: labels.length > 0 ? labels : undefined,
                dueDate: KanbanStore.text(data.dueDate) || undefined,
                sortOrder: typeof data.sortOrder === 'number' && Number.isFinite(data.sortOrder) ? data.sortOrder : undefined,
                slug: typeof data.slug === 'string' ? data.slug : undefined,
                waiting: data.waiting ? true : undefined,
                parsedEntries: parsedEntries.length > 0 ? parsedEntries : undefined,
                assets: KanbanStore.assets(data.assets),
            };
        } catch {
            return null;
        }
    }
}
