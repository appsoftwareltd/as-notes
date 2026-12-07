import * as vscode from 'vscode';
import type { KanbanStore } from './KanbanStore.js';
import type { KanbanBoardConfigStore } from './KanbanBoardConfigStore.js';
import type { LogService } from './LogService.js';
import { NO_OP_LOGGER } from './LogService.js';
import { isProtectedLane, isReservedLane, slugifyLane, PROTECTED_LANES, ASSETS_DIR } from './KanbanTypes.js';
import type { Priority } from './KanbanTypes.js';
import { KanbanError, errorDetail } from './KanbanQueue.js';

/** Default asset size warning threshold in bytes (10 MB). */
const DEFAULT_ASSET_SIZE_WARNING_BYTES = 10 * 1024 * 1024;

export class KanbanEditorPanel {
    public static readonly VIEW_TYPE = 'as-notes.kanbanPanel';
    public static currentPanel: KanbanEditorPanel | undefined;

    private readonly _panel: vscode.WebviewPanel;
    private readonly _logger: LogService;
    private _disposables: vscode.Disposable[] = [];
    private _webviewReady = false;
    private _pendingMessages: unknown[] = [];

    // ── Public API ───────────────────────────────────────────────────────

    public static createOrShow(
        extensionUri: vscode.Uri,
        kanbanStore: KanbanStore,
        boardConfigStore: KanbanBoardConfigStore,
        logger?: LogService,
    ): KanbanEditorPanel {
        const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

        if (KanbanEditorPanel.currentPanel) {
            KanbanEditorPanel.currentPanel._panel.reveal(column);
            return KanbanEditorPanel.currentPanel;
        }

        const panel = vscode.window.createWebviewPanel(
            KanbanEditorPanel.VIEW_TYPE,
            'Kanban Board',
            column,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(extensionUri, 'dist', 'webview'),
                    kanbanStore.kanbanRootUri,
                ],
            },
        );

        KanbanEditorPanel.currentPanel = new KanbanEditorPanel(
            panel, extensionUri, kanbanStore, boardConfigStore, logger,
        );
        return KanbanEditorPanel.currentPanel;
    }

    public static revive(
        panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        kanbanStore: KanbanStore,
        boardConfigStore: KanbanBoardConfigStore,
        logger?: LogService,
    ): void {
        KanbanEditorPanel.currentPanel = new KanbanEditorPanel(
            panel, extensionUri, kanbanStore, boardConfigStore, logger,
        );
    }

    public async refresh(): Promise<void> {
        await this._sendState();
    }

    public triggerCreateModal(): void {
        const msg = { type: 'openCreateModal' };
        if (this._webviewReady) {
            this._panel.webview.postMessage(msg);
        } else {
            this._pendingMessages.push(msg);
        }
    }

    // ── Constructor ──────────────────────────────────────────────────────

    private constructor(
        panel: vscode.WebviewPanel,
        private readonly _extensionUri: vscode.Uri,
        private readonly _kanbanStore: KanbanStore,
        private readonly _boardConfigStore: KanbanBoardConfigStore,
        logger?: LogService,
    ) {
        this._panel = panel;
        this._logger = logger ?? NO_OP_LOGGER;

        this._panel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this._extensionUri, 'dist', 'webview'),
                this._kanbanStore.kanbanRootUri,
            ],
        };

        this._setWebviewHtml();

        this._panel.webview.onDidReceiveMessage(
            (message) => this._receive(message),
            undefined,
            this._disposables,
        );

        this._disposables.push(this._kanbanStore.onDidChange(() => this._sendState()));
        this._disposables.push(this._boardConfigStore.onDidChange(() => this._sendState()));

        // Card files and board.yaml are also written outside the board: by a person in an
        // editor, a sync client, git. Read them again when one changes, and now: nothing
        // watched them while the panel was closed.
        const reloadCards = () => this._kanbanStore.reload().catch((err) => this._logger.error('kanbanPanel', `Reload of the cards failed: ${errorDetail(err)}`));
        const reloadConfig = () => this._boardConfigStore.reload().catch((err) => this._logger.error('kanbanPanel', `Reload of board.yaml failed: ${errorDetail(err)}`));
        const cardWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(this._kanbanStore.kanbanRootUri, '**/card_*.md'),
        );
        const configWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(this._kanbanStore.kanbanRootUri, '*/board.yaml'),
        );
        for (const [watcher, reload] of [[cardWatcher, reloadCards], [configWatcher, reloadConfig]] as const) {
            this._disposables.push(watcher.onDidChange(reload), watcher.onDidCreate(reload), watcher.onDidDelete(reload), watcher);
        }
        void reloadCards();
        void reloadConfig();

        this._panel.onDidDispose(() => this._dispose(), undefined, this._disposables);
    }

    // ── Webview HTML ─────────────────────────────────────────────────────

    private _setWebviewHtml(): void {
        const webview = this._panel.webview;

        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'webview', 'kanban.js'),
        );
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'webview', 'kanban.css'),
        );

        this._panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource}; img-src ${webview.cspSource};">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${styleUri}">
    <title>Kanban Board</title>
</head>
<body>
    <div id="app"></div>
    <script src="${scriptUri}"></script>
</body>
</html>`;
    }

    // ── State ────────────────────────────────────────────────────────────

    private async _sendState(): Promise<void> {
        const cards = this._kanbanStore.getAll()
            .sort((a, b) => {
                const sa = a.sortOrder ?? Date.parse(a.created);
                const sb = b.sortOrder ?? Date.parse(b.created);
                return sa - sb;
            });
        const config = this._boardConfigStore.get();
        const boardSlug = this._kanbanStore.currentBoard;

        // Build asset URIs for webview
        const assetBaseUri = boardSlug
            ? this._panel.webview.asWebviewUri(
                vscode.Uri.joinPath(this._kanbanStore.kanbanRootUri, boardSlug, ASSETS_DIR),
            ).toString()
            : '';

        const msg: Record<string, unknown> = {
            type: 'stateUpdate',
            state: { cards, config, boardSlug, assetBaseUri },
        };
        if (this._webviewReady) {
            await this._panel.webview.postMessage(msg);
        } else {
            this._pendingMessages.push(msg);
        }
    }

    // ── Message Handlers ─────────────────────────────────────────────────

    /** What to say when a message fails for a reason the stores have no plain words for. */
    private static readonly FAILED: Record<string, string> = {
        moveCard: 'The card could not be moved.',
        createCard: 'The card could not be created.',
        updateCardMeta: 'The card could not be saved.',
        deleteCard: 'The card could not be deleted.',
        archiveCard: 'The card could not be archived.',
        addLane: 'The lane could not be added.',
        removeLane: 'The lane could not be removed.',
        renameLane: 'The lane could not be renamed.',
        moveLane: 'The lane could not be moved.',
        addAsset: 'The file could not be attached.',
        removeAsset: 'The attachment could not be removed.',
        openAsset: 'The attachment could not be opened.',
        openCardFile: 'The card file could not be opened.',
    };

    /**
     * Carry out a message from the webview. One that fails is told twice: the log gets the
     * error, the person gets plain words, and the board is sent again as it is on disk, so a
     * change that was not saved is not shown as saved.
     */
    private async _receive(message: { type?: unknown } | null | undefined): Promise<void> {
        const type = String(message?.type);
        this._logger.info('kanbanPanel', `Message: ${type}`);
        try {
            await this._handleMessage(message);
        } catch (err) {
            this._logger.error('kanbanPanel', `Message "${type}" failed: ${errorDetail(err)}`);
            const words = err instanceof KanbanError
                ? err.message
                : `${KanbanEditorPanel.FAILED[type] ?? 'That could not be done.'} The board shows what is on disk. The AS Notes log has the detail.`;
            void vscode.window.showErrorMessage(`AS Notes: ${words}`);
            await this._sendState();
        }
    }

    /** A lane of the board, from a message. A name that is not one of the board's lanes never reaches a path. */
    private _lane(lane: unknown): string {
        if (typeof lane !== 'string' || !this._boardConfigStore.get().lanes.includes(lane)) {
            throw new KanbanError(`This board has no lane "${String(lane)}". The board shows what is on disk.`);
        }
        return lane;
    }

    private async _handleMessage(message: any): Promise<void> {
        switch (message?.type) {
            case 'ready':
                await this._sendState();
                this._webviewReady = true;
                for (const msg of this._pendingMessages) {
                    this._panel.webview.postMessage(msg);
                }
                this._pendingMessages = [];
                break;

            case 'selectBoard':
                vscode.commands.executeCommand('as-notes.selectKanbanBoard');
                break;

            case 'moveCard': {
                const card = this._kanbanStore.get(message.cardId);
                if (card) {
                    const newLane = this._lane(message.lane);
                    if (typeof message.sortOrder === 'number' && Number.isFinite(message.sortOrder)) {
                        card.sortOrder = message.sortOrder;
                    }
                    await this._kanbanStore.moveCardToLane(message.cardId, newLane);
                }
                break;
            }

            case 'createCard': {
                const title = (message.title ?? '').trim();
                if (!title) { break; }
                const lane = message.lane ? this._lane(message.lane) : this._boardConfigStore.get().lanes[0] || 'todo';
                const card = this._kanbanStore.createCard(title, lane);

                // Assign sortOrder: place at end of target lane
                const laneTasks = this._kanbanStore.getAll()
                    .filter((c) => c.lane === lane)
                    .sort((a, b) => (a.sortOrder ?? Date.parse(a.created)) - (b.sortOrder ?? Date.parse(b.created)));
                const lastOrder = laneTasks.length > 0
                    ? (laneTasks[laneTasks.length - 1].sortOrder ?? Date.parse(laneTasks[laneTasks.length - 1].created))
                    : 0;
                card.sortOrder = lastOrder + 1;
                card.priority = message.priority as Priority | undefined;
                card.assignee = message.assignee as string | undefined;
                card.labels = message.labels as string[] | undefined;
                card.dueDate = message.dueDate as string | undefined;
                card.description = (message.description ?? '').trim();
                card.waiting = message.waiting ? true : undefined;

                await this._kanbanStore.save(card);
                break;
            }

            case 'deleteCard':
                await this._kanbanStore.delete(message.cardId);
                break;

            case 'updateCardMeta': {
                const card = this._kanbanStore.get(message.cardId);
                if (!card) { break; }
                // The dialog sends the fields the person changed, and null for one they emptied.
                // A field it does not name stays as it is: it may have been changed elsewhere
                // since the dialog was opened.
                const changed = (field: string) => Object.prototype.hasOwnProperty.call(message, field);
                if (changed('priority')) { card.priority = (message.priority ?? undefined) as Priority | undefined; }
                if (changed('assignee')) { card.assignee = (message.assignee ?? undefined) as string | undefined; }
                if (changed('labels')) { card.labels = (message.labels ?? undefined) as string[] | undefined; }
                if (changed('dueDate')) { card.dueDate = (message.dueDate ?? undefined) as string | undefined; }
                if (changed('waiting')) { card.waiting = message.waiting ? true : undefined; }
                if (typeof message.description === 'string') {
                    card.description = message.description.trim();
                }
                if (changed('lane') && message.lane !== card.lane) {
                    await this._kanbanStore.moveCardToLane(message.cardId, this._lane(message.lane));
                } else {
                    await this._kanbanStore.save(card);
                }
                break;
            }


            case 'addLane': {
                const config = this._boardConfigStore.get();
                const laneName = await vscode.window.showInputBox({
                    prompt: 'Enter lane name',
                    placeHolder: 'Lane name',
                    validateInput: (v) => {
                        const slug = slugifyLane(v);
                        if (!slug) { return 'Name cannot be empty'; }
                        if (isProtectedLane(slug)) { return `"${slug}" is a reserved lane name`; }
                        if (isReservedLane(slug)) { return `"${slug}" is reserved and cannot be used`; }
                        if (config.lanes.includes(slug)) { return `A lane named "${slug}" already exists`; }
                        return null;
                    },
                });
                if (laneName) {
                    const slug = slugifyLane(laneName);
                    if (slug && !isReservedLane(slug)) {
                        await this._boardConfigStore.addLane(slug);
                    }
                }
                break;
            }

            case 'removeLane': {
                const laneSlug = message.laneId as string;
                if (isProtectedLane(laneSlug)) {
                    vscode.window.showWarningMessage(`The ${laneSlug.toUpperCase()} lane cannot be removed.`);
                    break;
                }
                if (!this._boardConfigStore.get().lanes.includes(laneSlug)) { break; }
                const laneCards = this._kanbanStore.getAll().filter((c) => c.lane === laneSlug);
                if (laneCards.length > 0) {
                    const confirm = await vscode.window.showWarningMessage(
                        `Removing this lane will delete ${laneCards.length} card${laneCards.length === 1 ? '' : 's'}. Continue?`,
                        { modal: true }, 'Yes',
                    );
                    if (confirm !== 'Yes') { break; }
                    for (const card of laneCards) {
                        await this._kanbanStore.delete(card.id);
                    }
                }
                // The folder goes with the lane, so the name is free for another lane
                await this._kanbanStore.removeLaneFolder(laneSlug);
                await this._boardConfigStore.removeLane(laneSlug);
                break;
            }

            case 'renameLane': {
                const config = this._boardConfigStore.get();
                const oldSlug = message.laneId as string;
                if (!config.lanes.includes(oldSlug)) { break; }
                if (isProtectedLane(oldSlug)) {
                    vscode.window.showWarningMessage(`The ${oldSlug.toUpperCase()} lane cannot be renamed.`);
                    break;
                }
                const newName = await vscode.window.showInputBox({
                    prompt: 'Rename lane',
                    value: oldSlug.replace(/-/g, ' '),
                    validateInput: (v) => {
                        const newSlug = slugifyLane(v);
                        if (!newSlug) { return 'Name cannot be empty'; }
                        if (PROTECTED_LANES.includes(newSlug)) { return `Cannot rename to "${newSlug}" — reserved`; }
                        if (isReservedLane(newSlug)) { return `"${newSlug}" is reserved`; }
                        if (newSlug !== oldSlug && config.lanes.includes(newSlug)) { return `"${newSlug}" already exists`; }
                        return null;
                    },
                });
                if (newName) {
                    const newSlug = slugifyLane(newName);
                    if (newSlug && newSlug !== oldSlug && !isProtectedLane(newSlug) && !isReservedLane(newSlug)) {
                        // The folder first: when it cannot be renamed the lane keeps its name and its cards
                        await this._kanbanStore.renameLane(oldSlug, newSlug);
                        try {
                            await this._boardConfigStore.renameLane(oldSlug, newSlug);
                        } catch (err) {
                            await this._kanbanStore.renameLane(newSlug, oldSlug);
                            throw err;
                        }
                    }
                }
                break;
            }

            case 'moveLane':
                await this._boardConfigStore.moveLane(message.sourceLaneId, message.targetLaneId);
                break;

            case 'archiveCard': {
                const card = this._kanbanStore.get(message.cardId);
                if (card) {
                    await this._kanbanStore.moveCardToLane(message.cardId, 'archive');
                }
                break;
            }

            case 'addUser':
                if (typeof message.name === 'string' && message.name) { await this._boardConfigStore.addUser(message.name); }
                break;

            case 'addLabel':
                if (typeof message.name === 'string' && message.name) { await this._boardConfigStore.addLabel(message.name); }
                break;

            case 'addAsset': {
                const card = this._kanbanStore.get(message.cardId);
                if (!card) { break; }
                const fileUris = await vscode.window.showOpenDialog({
                    canSelectMany: true,
                    openLabel: 'Add Asset',
                    title: 'Select files to attach to this card',
                });
                if (!fileUris || fileUris.length === 0) { break; }
                for (const uri of fileUris) {
                    await this._checkSizeAndAddAsset(card.id, uri);
                }
                break;
            }

            case 'removeAsset': {
                await this._kanbanStore.removeAsset(message.cardId, message.filename);
                break;
            }



            case 'openAsset': {
                const card = this._kanbanStore.get(message.cardId);
                if (!card) { break; }
                // The store refuses a name that is not a plain file name
                const assetUri = this._kanbanStore.getAssetUri(card.id, message.filename);
                await vscode.commands.executeCommand('vscode.open', assetUri);
                break;
            }

            case 'openCardFile': {
                const card = this._kanbanStore.get(message.cardId);
                if (card) {
                    const uri = this._kanbanStore.getCardUri(message.cardId);
                    const doc = await vscode.workspace.openTextDocument(uri);
                    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Active });
                }
                break;
            }
        }
    }

    /** Check file size and warn if it exceeds the threshold, then add the asset. */
    private async _checkSizeAndAddAsset(cardId: string, sourceUri: vscode.Uri): Promise<void> {
        const warningMB = vscode.workspace.getConfiguration('as-notes')
            .get<number>('kanbanAssetSizeWarningMB', 10);
        const warningBytes = warningMB * 1024 * 1024;

        if (warningBytes > 0) {
            try {
                const stat = await vscode.workspace.fs.stat(sourceUri);
                if (stat.size > warningBytes) {
                    const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);
                    const proceed = await vscode.window.showWarningMessage(
                        `This file is ${sizeMB} MB. Large files may slow down version control. Add anyway?`,
                        { modal: true }, 'Add', 'Cancel',
                    );
                    if (proceed !== 'Add') { return; }
                }
            } catch {
                // Can't stat — proceed without warning
            }
        }

        const config = this._boardConfigStore.get();
        const currentUser = config.users?.[0]; // Best guess for addedBy
        await this._kanbanStore.addAsset(cardId, sourceUri, currentUser);
    }

    // ── Dispose ──────────────────────────────────────────────────────────

    private _dispose(): void {
        KanbanEditorPanel.currentPanel = undefined;
        for (const d of this._disposables) { d.dispose(); }
        this._disposables = [];
    }
}
