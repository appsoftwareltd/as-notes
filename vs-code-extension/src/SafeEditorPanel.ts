/**
 * SafeEditorPanel - the full entry editor, a Tailwind webview in an editor tab.
 *
 * The editor is a buffered form: every edit mutates a host-side Draft, and
 * nothing reaches the KDBX entry (or disk) until the user presses Save. The
 * panel tracks a dirty flag; closing the tab with unsaved changes prompts to
 * save or discard, and a workspace-close flush persists dirty drafts. The
 * webview only ever receives the single entry on screen (never the whole db),
 * and the live authenticator code is computed in the host and streamed. The
 * authenticator key itself is sent only when the person asks to see it.
 */

import * as vscode from 'vscode';
import { SafeSessionService, SafeChangedOnDiskError } from './SafeSessionService';
import { SafeTreeProvider } from './SafeTreeProvider';
import { SafeAttachmentService } from './SafeAttachmentService';
import { copyEphemeral } from './safeClipboard';
import { basename } from 'path';
import type * as kdbxweb from 'kdbxweb';
import {
    findLiveEntry,
    entryAttachment,
    computeTotp,
    normalizeAuthenticatorKey,
    totpConfigFromRaw,
    createDraft,
    draftToView,
    applyDraft,
    fieldTextOf,
    Draft,
} from './SafeService';

const STANDARD_FIELD_MAP: Record<string, string> = {
    title: 'Title',
    username: 'UserName',
    password: 'Password',
    url: 'URL',
    notes: 'Notes',
};

function emptyDraft(): Draft {
    return {
        values: Object.create(null), protectedFields: [], tags: [], icon: 0,
        expires: false, expiryTime: null, moveToGroup: null,
        addedAttachments: Object.create(null), removedAttachments: [],
    };
}

export class SafeEditorPanel {
    private static readonly panels = new Map<string, SafeEditorPanel>();

    private draft: Draft;
    private dirty = false;
    /** Counts edits, so a save knows whether the draft changed while it ran. */
    private edits = 0;
    /** Counts the webview's messages. The webview is told how many an entry it is sent has taken in. */
    private received = 0;
    /** Custom fields renamed here, old name to new: the webview may send a value under the old name before it is drawn again. */
    private readonly renamed = new Map<string, string>();
    private discardOnClose = false;
    private totpTimer: NodeJS.Timeout | undefined;
    private readonly disposables: vscode.Disposable[] = [];

    static open(
        entryUuid: string,
        session: SafeSessionService,
        tree: SafeTreeProvider,
        attachments: SafeAttachmentService,
        extensionUri: vscode.Uri,
    ): void {
        const existing = SafeEditorPanel.panels.get(entryUuid);
        if (existing) {
            existing.panel.reveal();
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'as-notes.safeEntry',
            'Safe Entry',
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist', 'webview')],
                retainContextWhenHidden: false, // don't keep decrypted fields in a hidden DOM
            },
        );
        SafeEditorPanel.panels.set(
            entryUuid,
            new SafeEditorPanel(panel, entryUuid, session, tree, attachments, extensionUri),
        );
    }

    /** Dispose every open editor, discarding unsaved drafts (used when the safe locks). */
    static closeAll(): void {
        for (const panel of [...SafeEditorPanel.panels.values()]) {
            panel.discardOnClose = true;
            panel.panel.dispose();
        }
    }

    /**
     * Close the editors of entries that are no longer in the safe: deleted, or moved to the
     * Recycle Bin, in the tree. Their drafts go with them, so a save cannot bring one back.
     */
    static closeDeleted(session: SafeSessionService): void {
        for (const panel of [...SafeEditorPanel.panels.values()]) {
            if (!session.isUnlocked || !findLiveEntry(session.db, panel.entryUuid)) {
                panel.discardOnClose = true;
                panel.panel.dispose();
            }
        }
    }

    /** Send every open editor its entry again: its group or the groups' names changed in the tree. */
    static refreshOpen(): void {
        for (const panel of SafeEditorPanel.panels.values()) {
            panel.sendEntry();
        }
    }

    /** Whether any open editor holds changes that are not in the safe yet. */
    static get hasUnsavedDrafts(): boolean {
        return [...SafeEditorPanel.panels.values()].some((panel) => panel.dirty);
    }

    /** Whether the editor of this entry is open with changes that are not in the safe yet. */
    static hasUnsavedDraft(entryUuid: string): boolean {
        return SafeEditorPanel.panels.get(entryUuid)?.dirty ?? false;
    }

    /**
     * Commit any dirty drafts to their entries so a lock or a workspace-close flush can
     * persist them. Returns true if anything was applied. A draft that is typed into while it
     * is applied stays dirty, and is committed again by the lock.
     */
    static async commitDirtyDrafts(session: SafeSessionService): Promise<boolean> {
        let any = false;
        for (const panel of [...SafeEditorPanel.panels.values()]) {
            if (panel.dirty && session.isUnlocked) {
                const entry = findLiveEntry(session.db, panel.entryUuid);
                if (!entry) {
                    // Deleted in the tree: there is nothing to commit the draft to
                    panel.discardOnClose = true;
                    panel.panel.dispose();
                    continue;
                }
                const edits = panel.edits;
                entry.pushHistory();
                await panel.applyDraft(entry);
                if (panel.edits === edits) {
                    panel.dirty = false;
                }
                any = true;
            }
        }
        return any;
    }

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        private readonly entryUuid: string,
        private readonly session: SafeSessionService,
        private readonly tree: SafeTreeProvider,
        private readonly attachments: SafeAttachmentService,
        extensionUri: vscode.Uri,
    ) {
        const entry = this.entry();
        this.draft = entry ? createDraft(entry) : emptyDraft();
        this.panel.webview.html = this.renderHtml(extensionUri);
        this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.disposables);
        this.panel.onDidDispose(() => void this.onClosed(), null, this.disposables);
        // Lock while this editor is open → close it (discarding the draft).
        this.disposables.push(
            this.session.onDidChangeState(() => {
                if (!this.session.isUnlocked) {
                    this.discardOnClose = true;
                    this.panel.dispose();
                }
            }),
        );
    }

    /** The entry being edited, while it is in the safe: not when it was deleted in the tree. */
    private entry(): kdbxweb.KdbxEntry | undefined {
        return this.session.isUnlocked ? findLiveEntry(this.session.db, this.entryUuid) : undefined;
    }

    private setDirty(): void {
        this.edits++;
        this.dirty = true;
        void this.panel.webview.postMessage({ type: 'dirty', dirty: true });
    }

    // ── Messaging ─────────────────────────────────────────────────────────────

    private async onMessage(message: { type: string; [k: string]: unknown }): Promise<void> {
        // A webview that was hidden is made anew and counts its messages from "ready" again
        this.received = message.type === 'ready' ? 1 : this.received + 1;
        this.session.touch();
        const entry = this.entry();
        if (!entry) {
            this.discardOnClose = true;
            this.panel.dispose();
            return;
        }
        const d = this.draft;

        switch (message.type) {
            case 'ready':
                this.sendEntry();
                this.startTotp();
                break;

            case 'updateField': {
                const key = STANDARD_FIELD_MAP[message.field as string];
                if (key) {
                    d.values[key] = String(message.value ?? '');
                    this.setDirty();
                }
                break;
            }

            case 'updateCustom': {
                // A value typed just after a rename arrives under the old name. It is the
                // renamed field's: no field is made under a name that is gone.
                const sent = String(message.name);
                const name = sent in d.values ? sent : this.renamed.get(sent);
                if (name !== undefined && name in d.values) {
                    d.values[name] = String(message.value ?? '');
                    this.setDirty();
                    // The editor drew the new name without this value: show it there
                    if (name !== sent) { this.sendEntry(); }
                }
                break;
            }

            case 'addCustomPrompt': {
                const name = (await vscode.window.showInputBox({
                    prompt: 'New field name',
                    validateInput: (v) =>
                        v.trim() in d.values ? 'A field with that name already exists.' : undefined,
                }))?.trim();
                if (name && !(name in d.values)) {
                    d.values[name] = '';
                    this.renamed.delete(name);
                    this.setDirty();
                    this.sendEntry();
                }
                break;
            }

            case 'removeCustom':
                if (String(message.name) in d.values) {
                    delete d.values[String(message.name)];
                    this.setDirty();
                    this.sendEntry();
                }
                break;

            case 'renameCustom': {
                const oldName = String(message.oldName);
                const newName = String(message.newName).trim();
                if (!(oldName in d.values)) {
                    vscode.window.showWarningMessage(`AS Notes: The field "${oldName}" is no longer there, so it was not renamed.`);
                } else if (!newName) {
                    vscode.window.showWarningMessage('AS Notes: A field needs a name.');
                } else if (newName in d.values) {
                    if (newName !== oldName) {
                        vscode.window.showWarningMessage(`AS Notes: A field named "${newName}" already exists.`);
                    }
                } else {
                    d.values[newName] = d.values[oldName];
                    delete d.values[oldName];
                    d.protectedFields = d.protectedFields.map((f) => (f === oldName ? newName : f));
                    for (const [from, to] of this.renamed) {
                        if (to === oldName) { this.renamed.set(from, newName); }
                    }
                    this.renamed.set(oldName, newName);
                    this.renamed.delete(newName);
                    this.setDirty();
                }
                this.sendEntry(); // also when refused, so the old name shows again
                break;
            }

            case 'setTags':
                d.tags = (message.tags as string[]).map((t) => t.trim()).filter(Boolean);
                this.setDirty();
                break;

            case 'setIcon':
                d.icon = Number(message.icon) || 0;
                this.setDirty();
                this.sendEntry();
                break;

            case 'setExpiry':
                d.expires = Boolean(message.expires);
                d.expiryTime = (message.time as number) ?? null;
                this.setDirty();
                break;

            case 'moveToGroup':
                d.moveToGroup = String(message.groupUuid ?? '') || null;
                this.setDirty();
                break;

            case 'setTotp': {
                const normalized = normalizeAuthenticatorKey(String(message.value ?? '').trim());
                if (!normalized) {
                    vscode.window.showWarningMessage(
                        'AS Notes: Not a valid authenticator key. Paste an otpauth:// URI or a base32 secret.',
                    );
                    break;
                }
                d.values['otp'] = normalized;
                if (!d.protectedFields.includes('otp')) {
                    d.protectedFields.push('otp');
                }
                this.setDirty();
                this.startTotp();
                // The key that was typed is taken: the editor clears it from its field
                void this.panel.webview.postMessage({ type: 'authenticatorKeySaved' });
                this.sendEntry();
                break;
            }

            case 'revealTotp':
                // Only now, because the person asked to see it
                void this.panel.webview.postMessage({ type: 'authenticatorKey', value: d.values['otp'] ?? '' });
                break;

            case 'removeTotp':
                delete d.values['otp'];
                delete d.values['TOTP Seed'];
                delete d.values['TOTP Settings'];
                this.stopTotp();
                this.setDirty();
                this.sendEntry();
                break;

            case 'restoreHistory':
                this.loadVersionIntoDraft(entry, Number(message.index));
                break;

            case 'copy': {
                const what = message.what as string;
                if (what === 'username') {
                    await copyEphemeral(d.values['UserName'] ?? '', 'Username');
                } else if (what === 'password') {
                    await copyEphemeral(d.values['Password'] ?? '', 'Password');
                } else if (what === 'totp') {
                    const totp = totpConfigFromRaw(d.values['otp'] ?? '');
                    if (totp) {
                        await copyEphemeral(computeTotp(totp, Math.floor(Date.now() / 1000)), 'One-time code');
                    }
                }
                break;
            }

            case 'openAttachment':
                await this.withAttachmentBytes(entry, String(message.name), (bytes, name) =>
                    this.attachments.open(name, bytes));
                break;

            case 'saveAttachment':
                await this.withAttachmentBytes(entry, String(message.name), (bytes, name) =>
                    this.attachments.saveAs(name, bytes));
                break;

            case 'addAttachment': {
                const picked = await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    openLabel: 'Attach File',
                });
                if (picked?.[0]) {
                    const bytes = await vscode.workspace.fs.readFile(picked[0]);
                    const name = basename(picked[0].fsPath);
                    d.addedAttachments[name] = bytes;
                    d.removedAttachments = d.removedAttachments.filter((n) => n !== name);
                    this.setDirty();
                    this.sendEntry();
                }
                break;
            }

            case 'deleteAttachment': {
                const name = String(message.name);
                delete d.addedAttachments[name];
                if (!d.removedAttachments.includes(name)) {
                    d.removedAttachments.push(name);
                }
                this.setDirty();
                this.sendEntry();
                break;
            }

            case 'save':
                await this.commit();
                break;
        }
    }

    /** Fetch attachment bytes, preferring a pending add, else the stored binary. */
    private async withAttachmentBytes(
        entry: kdbxweb.KdbxEntry,
        name: string,
        use: (bytes: Uint8Array, name: string) => Promise<void>,
    ): Promise<void> {
        const bytes = this.draft.addedAttachments[name] ?? entryAttachment(entry, name);
        if (bytes) {
            await use(bytes, name);
        }
    }

    private loadVersionIntoDraft(entry: kdbxweb.KdbxEntry, index: number): void {
        const version = entry.history[index];
        if (!version) {
            return;
        }
        const values: Record<string, string> = Object.create(null);
        const protectedFields: string[] = [];
        for (const [name, value] of version.fields) {
            values[name] = fieldTextOf(value);
            if (typeof value !== 'string') {
                protectedFields.push(name);
            }
        }
        this.draft.values = values;
        this.draft.protectedFields = protectedFields;
        this.draft.tags = [...version.tags];
        this.draft.icon = version.icon ?? 0;
        this.setDirty();
        this.startTotp();
        this.sendEntry();
    }

    /**
     * Put the draft into the entry. The attachments that went in are taken off the draft's
     * lists, so a draft that is typed into meanwhile, and applied again, does not add them twice.
     */
    private async applyDraft(entry: kdbxweb.KdbxEntry): Promise<void> {
        const added = { ...this.draft.addedAttachments };
        const removed = [...this.draft.removedAttachments];
        await applyDraft(this.session.db, entry, { ...this.draft, addedAttachments: added, removedAttachments: removed });
        for (const [name, bytes] of Object.entries(added)) {
            if (this.draft.addedAttachments[name] === bytes) { delete this.draft.addedAttachments[name]; }
        }
        this.draft.removedAttachments = this.draft.removedAttachments.filter((name) => !removed.includes(name));
    }

    /** Commit the draft to the entry and write the file. */
    private async commit(): Promise<void> {
        const entry = this.entry();
        if (!entry) {
            return;
        }
        try {
            const edits = this.edits;
            if (this.dirty) {
                entry.pushHistory(); // one history version per save
                await this.applyDraft(entry);
                this.session.markDirty();
            }
            const result = await this.session.save();
            this.tree.refresh();
            // Text typed while the save ran is in the draft and not in the entry: keep both as they are
            const typedMeanwhile = this.edits !== edits;
            if (!typedMeanwhile) {
                this.draft = createDraft(entry); // resync draft with the persisted entry
                this.dirty = false;
            }
            // Sent either way: the history has a new version, and the editor keeps what was typed
            this.sendEntry();
            if (!typedMeanwhile) {
                void this.panel.webview.postMessage({ type: 'saved' });
            }
            // A copy is announced by the session, with where it is
            if (result !== 'copied') {
                void vscode.window.showInformationMessage('AS Notes: Safe saved.');
            }
        } catch (err) {
            vscode.window.showErrorMessage(err instanceof SafeChangedOnDiskError
                ? `AS Notes: ${err.message}`
                : `AS Notes: Failed to save safe - ${(err as Error).message}`);
        } finally {
            void this.panel.webview.postMessage({ type: 'saveDone' });
        }
    }

    private sendEntry(): void {
        const entry = this.entry();
        if (!entry) {
            return;
        }
        const view = draftToView(this.session.db, entry, this.draft);
        this.panel.title = view.title ? `Safe: ${view.title}` : 'Safe Entry';
        // `seen` is how many of the editor's messages this view has taken in: what it typed after that is newer
        void this.panel.webview.postMessage({ type: 'entry', view, dirty: this.dirty, seen: this.received });
    }

    // ── TOTP streaming (from the draft's pending key) ─────────────────────────

    private startTotp(): void {
        this.stopTotp();
        const tick = () => {
            const totp = totpConfigFromRaw(this.draft.values['otp'] ?? '');
            if (!totp) {
                return;
            }
            const now = Math.floor(Date.now() / 1000);
            void this.panel.webview.postMessage({
                type: 'totp',
                code: computeTotp(totp, now),
                remaining: totp.period - (now % totp.period),
                period: totp.period,
            });
        };
        tick();
        this.totpTimer = setInterval(tick, 1000);
    }

    private stopTotp(): void {
        if (this.totpTimer) {
            clearInterval(this.totpTimer);
            this.totpTimer = undefined;
        }
    }

    // ── HTML shell ────────────────────────────────────────────────────────────

    private renderHtml(extensionUri: vscode.Uri): string {
        const webview = this.panel.webview;
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'safe.js'),
        );
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'safe.css'),
        );
        const codiconUri = webview.asWebviewUri(
            vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'codicon.css'),
        );
        const nonce = getNonce();
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource}; font-src ${webview.cspSource};">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${codiconUri}">
    <link rel="stylesheet" href="${styleUri}">
    <title>Safe Entry</title>
</head>
<body>
    <div id="app"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
    }

    /** Tab closed: clean up, and (unless discarding) offer to save unsaved changes. */
    private async onClosed(): Promise<void> {
        this.stopTotp();
        SafeEditorPanel.panels.delete(this.entryUuid);
        while (this.disposables.length) {
            this.disposables.pop()?.dispose();
        }
        if (this.discardOnClose || !this.dirty || !this.session.isUnlocked) {
            return;
        }
        const entry = findLiveEntry(this.session.db, this.entryUuid);
        if (!entry) {
            return;
        }
        const title = this.draft.values['Title'] || '(no title)';
        const choice = await vscode.window.showWarningMessage(
            `You closed "${title}" with unsaved changes.`,
            { modal: true },
            'Save',
            'Discard',
        );
        if (choice === 'Save') {
            try {
                entry.pushHistory();
                await applyDraft(this.session.db, entry, this.draft);
                this.session.markDirty();
                const result = await this.session.save();
                this.tree.refresh();
                if (result !== 'copied') {
                    void vscode.window.showInformationMessage('AS Notes: Safe saved.');
                }
            } catch (err) {
                vscode.window.showErrorMessage(err instanceof SafeChangedOnDiskError
                    ? `AS Notes: ${err.message}`
                    : `AS Notes: Failed to save safe - ${(err as Error).message}`);
            }
        }
    }
}

function getNonce(): string {
    let text = '';
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return text;
}
