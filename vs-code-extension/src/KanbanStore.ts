import * as vscode from 'vscode';
import { parse, stringify } from 'yaml';
import type { Card, Priority, CardEntryDisplay, AssetMeta } from './KanbanTypes.js';
import { RESERVED_LANES, ASSETS_DIR } from './KanbanTypes.js';
import type { LogService } from './LogService.js';
import { NO_OP_LOGGER } from './LogService.js';

export class KanbanStore {
    private cards: Map<string, Card> = new Map();
    private readonly kanbanUri: vscode.Uri;
    private boardSlug: string = '';
    /** The lane folder each card's file is in, which its `lane` differs from until it is written. */
    private onDisk: Map<string, string> = new Map();
    /** How many writes are asked for and not done, by card. A reload leaves these cards as they are. */
    private readonly pending = new Map<string, number>();
    /** Cards whose deletion is asked for and not done. Nothing brings these back. */
    private readonly deleting = new Set<string>();
    private lastOperation: Promise<void> = Promise.resolve();
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChange = this._onDidChange.event;
    private readonly logger: LogService;

    constructor(kanbanRootUri: vscode.Uri, logger?: LogService) {
        this.kanbanUri = kanbanRootUri;
        this.logger = logger ?? NO_OP_LOGGER;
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

    /**
     * Run `operation` after every operation asked for before it. Each one reads a card file,
     * waits, and writes: two at once could write a card into two lanes, or drop a move that
     * arrives while the board is being reloaded.
     */
    private enqueue<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.lastOperation.then(operation);
        this.lastOperation = result.then(() => undefined, () => undefined);
        return result;
    }

    /** Set the active board and reload cards. */
    selectBoard(slug: string): Promise<void> {
        return this.enqueue(async () => {
            if (slug !== this.boardSlug) { this.cards = new Map(); }
            this.boardSlug = slug;
            await this.loadCards();
        });
    }

    /** Load all cards for the current board from disk. */
    reload(): Promise<void> {
        return this.enqueue(() => this.loadCards());
    }

    private async loadCards(): Promise<void> {
        // The cards stay readable until the new ones are all loaded
        const loaded = new Map<string, Card>();
        if (!this.boardSlug) {
            this.cards = loaded;
            this.onDisk.clear();
            this._onDidChange.fire();
            return;
        }
        try {
            const entries = await vscode.workspace.fs.readDirectory(this.boardUri);
            for (const [name, type] of entries) {
                if (type === vscode.FileType.Directory
                    && !RESERVED_LANES.includes(name)
                    && name !== ASSETS_DIR) {
                    await this.loadCardsFromDirectory(name, loaded);
                }
            }
            this.logger.info('kanbanStore', `Loaded ${loaded.size} cards for board "${this.boardSlug}"`);
        } catch {
            // Board directory may not exist yet
        }
        this.onDisk = new Map([...loaded].map(([id, card]) => [id, card.lane]));
        for (const id of this.pending.keys()) {
            const card = this.cards.get(id);
            if (card) { loaded.set(id, card); }
        }
        for (const id of this.deleting) { loaded.delete(id); }
        this.cards = loaded;
        this._onDidChange.fire();
    }

    private async loadCardsFromDirectory(lane: string, into: Map<string, Card>): Promise<void> {
        const dirUri = vscode.Uri.joinPath(this.boardUri, lane);
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(dirUri);
        } catch {
            return;
        }
        for (const [name, type] of entries) {
            if (type === vscode.FileType.File && name.endsWith('.md') && name.startsWith('card_')) {
                const uri = vscode.Uri.joinPath(dirUri, name);
                try {
                    const content = await vscode.workspace.fs.readFile(uri);
                    const text = new TextDecoder().decode(content);
                    const card = KanbanStore.deserialise(text);
                    if (card) {
                        card.id = name.slice(0, -3); // strip .md
                        card.lane = lane;
                        if (!card.slug) {
                            card.slug = KanbanStore.extractSlugFromId(card.id);
                        }
                        into.set(card.id, card);
                    }
                } catch {
                    // skip unreadable files
                }
            }
        }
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
        const card = this.cards.get(id);
        if (card) {
            return vscode.Uri.joinPath(this.boardUri, card.lane, `${id}.md`);
        }
        return vscode.Uri.joinPath(this.boardUri, 'todo', `${id}.md`);
    }

    /** Get the asset directory URI for a card. */
    getCardAssetsUri(id: string): vscode.Uri {
        return vscode.Uri.joinPath(this.assetsUri, id);
    }

    /** Write a card. The board shows it at once; the file follows. */
    save(card: Card): Promise<void> {
        if (this.deleting.has(card.id)) { return Promise.resolve(); }
        this.cards.set(card.id, card);
        this.pending.set(card.id, (this.pending.get(card.id) ?? 0) + 1);
        // A board selected before the write runs is not the one the card is on
        const board = this.boardSlug;
        return this.enqueue(() => (board === this.boardSlug ? this.writeCard(card) : Promise.resolve()).finally(() => {
            const left = this.pending.get(card.id)! - 1;
            if (left > 0) { this.pending.set(card.id, left); } else { this.pending.delete(card.id); }
        }));
    }

    /** Move a card to a lane, with any changes made to the object `get(id)` gave. */
    async moveCardToLane(id: string, newLane: string): Promise<void> {
        const card = this.cards.get(id);
        if (!card) { return; }
        card.lane = newLane;
        await this.save(card);
    }

    private async writeCard(card: Card): Promise<void> {
        const { id } = card;
        if (this.deleting.has(id)) { return; }
        card.updated = new Date().toISOString();

        const newDir = vscode.Uri.joinPath(this.boardUri, card.lane);
        const newUri = vscode.Uri.joinPath(newDir, `${id}.md`);
        const lane = card.lane;
        const oldLane = this.onDisk.get(id) ?? lane;
        const oldUri = vscode.Uri.joinPath(this.boardUri, oldLane, `${id}.md`);

        try { await vscode.workspace.fs.createDirectory(newDir); } catch { /* exists */ }

        // Read existing file to preserve markdown body (entries)
        let existingBody = '';
        try {
            const existing = await vscode.workspace.fs.readFile(oldUri);
            const existingText = new TextDecoder().decode(existing);
            existingBody = KanbanStore.extractMarkdownBody(existingText);
        } catch { /* new file */ }
        // Keep parsedEntries in sync with the body on disk
        const parsed = KanbanStore.parseEntries(existingBody);
        card.parsedEntries = parsed.length > 0 ? parsed : undefined;
        const content = new TextEncoder().encode(KanbanStore.serialise(card, existingBody));
        await vscode.workspace.fs.writeFile(newUri, content);
        this.onDisk.set(id, lane);

        if (oldLane !== lane) {
            try {
                await vscode.workspace.fs.delete(oldUri);
            } catch {
                // old file may not exist
            }
            this.logger.info('kanbanStore', `Moved card ${id} from ${oldLane} to ${lane}`);
        } else {
            this.logger.info('kanbanStore', `Saved card ${id}`);
        }
        this._onDidChange.fire();
    }

    delete(id: string): Promise<void> {
        const card = this.cards.get(id);
        this.cards.delete(id);
        this.deleting.add(id);
        return this.enqueue(() => this.removeCard(id, card).finally(() => this.deleting.delete(id)));
    }

    private async removeCard(id: string, card: Card | undefined): Promise<void> {
        const lane = this.onDisk.get(id) ?? card?.lane ?? 'todo';
        this.onDisk.delete(id);
        try {
            await vscode.workspace.fs.delete(vscode.Uri.joinPath(this.boardUri, lane, `${id}.md`));
            this.logger.info('kanbanStore', `Deleted card ${id}`);
        } catch { /* file may not exist */ }

        // Delete associated assets directory
        try {
            await vscode.workspace.fs.delete(this.getCardAssetsUri(id), { recursive: true });
        } catch { /* may not have assets */ }

        this._onDidChange.fire();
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
        return this.enqueue(() => this.writeAsset(cardId, sourceUri, addedBy));
    }

    private async writeAsset(cardId: string, sourceUri: vscode.Uri, addedBy?: string): Promise<AssetMeta | null> {
        const card = this.cards.get(cardId);
        if (!card) { return null; }

        const filename = sourceUri.path.split('/').pop() ?? 'unnamed';
        const cardAssetsDir = this.getCardAssetsUri(cardId);
        try {
            await vscode.workspace.fs.createDirectory(cardAssetsDir);
        } catch { /* exists */ }

        const destUri = vscode.Uri.joinPath(cardAssetsDir, filename);
        await vscode.workspace.fs.copy(sourceUri, destUri, { overwrite: true });

        const meta: AssetMeta = {
            filename,
            added: new Date().toISOString(),
            addedBy,
        };

        if (!card.assets) { card.assets = []; }
        // Replace if same filename exists
        const idx = card.assets.findIndex((a) => a.filename === filename);
        if (idx >= 0) {
            card.assets[idx] = meta;
        } else {
            card.assets.push(meta);
        }

        await this.writeCard(card);
        return meta;
    }

    /** Remove an asset file and its YAML reference. */
    removeAsset(cardId: string, filename: string): Promise<void> {
        return this.enqueue(() => this.deleteAsset(cardId, filename));
    }

    private async deleteAsset(cardId: string, filename: string): Promise<void> {
        const card = this.cards.get(cardId);
        if (!card) { return; }

        const assetUri = vscode.Uri.joinPath(this.getCardAssetsUri(cardId), filename);
        try {
            await vscode.workspace.fs.delete(assetUri);
        } catch { /* file may not exist */ }

        if (card.assets) {
            card.assets = card.assets.filter((a) => a.filename !== filename);
            if (card.assets.length === 0) { card.assets = undefined; }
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

    /** Extract the markdown body (everything after the closing `---` of frontmatter). */
    static extractMarkdownBody(text: string): string {
        const lines = text.split(/\r?\n/);
        if (lines.length === 0 || !KanbanStore.isFence(lines[0])) { return text; }
        for (let i = 1; i < lines.length; i++) {
            if (KanbanStore.isFence(lines[i])) {
                return lines.slice(i + 1).join('\n');
            }
        }
        return ''; // no closing fence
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

    /** Serialise a card to markdown with YAML frontmatter. */
    static serialise(card: Card, existingBody: string = ''): string {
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
        const frontmatter = stringify(data, { lineWidth: 0 });
        return `---\n${frontmatter}---\n${existingBody}`;
    }

    /** Deserialise a markdown file with YAML frontmatter into a Card. */
    static deserialise(text: string): Card | null {
        try {
            const lines = text.split(/\r?\n/);
            let frontmatterText: string;
            let body: string;

            if (lines.length > 0 && KanbanStore.isFence(lines[0])) {
                // Find closing ---
                let endIdx = -1;
                for (let i = 1; i < lines.length; i++) {
                    if (KanbanStore.isFence(lines[i])) { endIdx = i; break; }
                }
                if (endIdx === -1) { return null; } // No closing fence
                frontmatterText = lines.slice(1, endIdx).join('\n');
                body = lines.slice(endIdx + 1).join('\n');
            } else {
                // Try parsing as pure YAML for backwards compat
                frontmatterText = text;
                body = '';
            }

            const data = parse(frontmatterText) as Record<string, unknown>;
            if (!data || typeof data.title !== 'string') { return null; }

            const parsedEntries = KanbanStore.parseEntries(body);

            return {
                id: '',
                title: data.title,
                lane: '',
                created: (data.created as string) ?? new Date().toISOString(),
                updated: (data.updated as string) ?? new Date().toISOString(),
                description: (data.description as string) ?? '',
                priority: (data.priority as Priority) || undefined,
                assignee: (data.assignee as string) || undefined,
                labels: Array.isArray(data.labels) ? (data.labels as string[]) : undefined,
                dueDate: (data.dueDate as string) || undefined,
                sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : undefined,
                slug: typeof data.slug === 'string' ? data.slug : undefined,
                waiting: (data.waiting as boolean) || undefined,
                parsedEntries: parsedEntries.length > 0 ? parsedEntries : undefined,
                assets: Array.isArray(data.assets)
                    ? (data.assets as AssetMeta[])
                    : undefined,
            };
        } catch {
            return null;
        }
    }
}
