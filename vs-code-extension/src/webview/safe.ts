/**
 * safe.ts - the password-safe entry editor webview (browser side).
 *
 * Renders untrusted KDBX fields ONLY through the auto-escaping html`` helper
 * (ADR-0005). Text values are additionally written via `.value` (never string
 * attributes), so entry content never reaches an HTML parser. One-time codes
 * are streamed from the host, and the authenticator key they are made from is
 * received only when the person asks to see it.
 *
 * The host sends the entry again after many changes, and the form is drawn
 * again each time. What a person is doing survives that: the focus, the caret,
 * the scroll position, and text that is typed and not yet with the host.
 */

import { html, setHtml } from './dom';
import { KDBX_ICON_NAMES, KDBX_ICON_CODICONS } from '../safeIcons';

interface TotpView {
    digits: number;
    period: number;
    algorithm: string;
}

interface HistoryVersion {
    index: number;
    title: string;
    username: string;
    modified: number | null;
}

interface GroupRef {
    uuid: string;
    path: string;
}

interface EntryView {
    uuid: string;
    title: string;
    username: string;
    password: string;
    url: string;
    notes: string;
    customFields: Record<string, string>;
    tags: string[];
    attachmentNames: string[];
    totp: TotpView | null;
    hasAuthenticatorKey: boolean;
    historyCount: number;
    history: HistoryVersion[];
    expires: boolean;
    expiryTime: number | null;
    icon: number;
    groupUuid: string;
    groups: GroupRef[];
}

function toDateInputValue(ms: number | null): string {
    if (!ms) {
        return '';
    }
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };
const vscode = acquireVsCodeApi();

const app = document.getElementById('app')!;
let state: EntryView | null = null;
let passwordVisible = false;
let dirty = false;
/** The authenticator key, while it is shown because the person asked. Hidden again when the form is drawn again. */
let revealedKey: string | null = null;
/** How many messages were sent to the host. An entry says how many of them it has taken in. */
let sent = 0;
/** The number of the last message that carried each field's text, by the field's selector. */
const typedAt = new Map<string, number>();
/** What was last sent for the tags and for each custom field's name: text that differs is typed and not committed. */
const committed = new Map<string, string>();

function post(msg: unknown): void {
    sent++;
    vscode.postMessage(msg);
}

/** Reflect unsaved-changes state on the Save button (enabled + highlighted). */
function applySaveState(): void {
    const btn = document.getElementById('save') as HTMLButtonElement | null;
    if (btn) {
        btn.disabled = !dirty;
        btn.classList.toggle('has-changes', dirty);
    }
    const status = document.getElementById('save-status');
    if (status && dirty) {
        status.textContent = 'Unsaved changes';
    }
}

/** Show a spinner on the Save button while a save is in flight. */
function setSaving(saving: boolean): void {
    const btn = document.getElementById('save') as HTMLButtonElement | null;
    if (!btn) {
        return;
    }
    if (saving) {
        btn.disabled = true;
        setHtml(btn, html`<i class="codicon codicon-loading codicon-modifier-spin"></i> Saving…`);
    } else {
        setHtml(btn, html`<i class="codicon codicon-save"></i> Save`);
        applySaveState();
    }
}

// ── Render ────────────────────────────────────────────────────────────────

function render(): void {
    if (!state) {
        setHtml(app, html`<div class="empty">Loading…</div>`);
        return;
    }
    const s = state;

    const customRows = Object.keys(s.customFields).map(
        (name) => html`
            <div class="field custom" data-custom="${name}">
                <div class="row">
                    <input type="text" class="custom-name" data-rename-custom="${name}" title="Field name" />
                    <input type="text" data-custom-input="${name}" title="Value" />
                    <button class="btn danger" data-remove-custom="${name}" title="Remove field">✕</button>
                </div>
            </div>`,
    );

    const iconButtons = KDBX_ICON_NAMES.map(
        (name, i) => html`
            <button
                class="icon-opt ${i === s.icon ? 'selected' : ''}"
                data-icon="${i}"
                title="${name}"
            ><i class="codicon codicon-${KDBX_ICON_CODICONS[i]}"></i></button>`,
    );

    const historyRows = s.history
        .slice()
        .reverse()
        .map(
            (h) => html`
            <div class="history-row" data-history="${h.index}">
                <span class="name">${h.title || '(no title)'}${h.username ? ' · ' + h.username : ''}</span>
                <button class="btn" data-restore="${h.index}">Restore</button>
            </div>`,
        );

    const attachmentRows = s.attachmentNames.map(
        (name) => html`
            <div class="attachment" data-attachment="${name}">
                <span class="name">${name}</span>
                <button class="btn" data-open-attachment="${name}">Open</button>
                <button class="btn" data-save-attachment="${name}">Save As…</button>
                <button class="btn danger" data-delete-attachment="${name}">Delete</button>
            </div>`,
    );

    const totpBlock = html`
            <div class="field">
                <label>Authenticator key</label>
                <div class="row">
                    <input type="text" id="authkey-input" placeholder="${s.hasAuthenticatorKey ? 'A key is saved. Paste a new one to replace it' : 'otpauth://… or a base32 key (Bitwarden format)'}" />
                    ${s.hasAuthenticatorKey ? html`<button class="btn" id="toggle-authkey" title="Show authenticator key"><i class="codicon codicon-eye"></i></button>` : ''}
                    <button class="btn" id="set-totp">Save key</button>
                    ${s.totp ? html`<button class="btn danger" id="remove-totp">Remove</button>` : ''}
                </div>
                ${s.totp
            ? html`
                    <div class="row totp">
                        <span id="totp-code" class="totp-code">••••••</span>
                        <span id="totp-remaining" class="totp-remaining"></span>
                        <button class="btn" data-copy="totp" title="Copy one-time code"><i class="codicon codicon-copy"></i></button>
                    </div>`
            : ''}
            </div>`;

    const groupOptions = s.groups.map(
        (g) => html`<option value="${g.uuid}">${g.path}</option>`,
    );

    setHtml(
        app,
        html`
        <div class="editor">
            <div class="field">
                <label>Group (folder)</label>
                <select id="group-select">${groupOptions}</select>
            </div>
            <div class="field">
                <label>Title</label>
                <input type="text" data-field="title" />
            </div>
            <div class="field">
                <label>Username</label>
                <div class="row">
                    <input type="text" data-field="username" />
                    <button class="btn" data-copy="username" title="Copy username"><i class="codicon codicon-copy"></i></button>
                </div>
            </div>
            <div class="field">
                <label>Password</label>
                <div class="row">
                    <input type="password" data-field="password" id="password-input" />
                    <button class="btn" id="toggle-password" title="${passwordVisible ? 'Hide password' : 'Show password'}"><i class="codicon codicon-${passwordVisible ? 'eye-closed' : 'eye'}"></i></button>
                    <button class="btn" data-copy="password" title="Copy password"><i class="codicon codicon-copy"></i></button>
                </div>
            </div>
            <div class="field">
                <label>URL</label>
                <input type="text" data-field="url" />
            </div>
            <div class="field">
                <label>Notes</label>
                <textarea data-field="notes" rows="4"></textarea>
            </div>

            ${totpBlock}

            <div class="section">
                <div class="section-head">
                    <h3>Custom fields</h3>
                    <button class="btn" id="add-custom">Add field</button>
                </div>
                ${customRows}
            </div>

            <div class="field">
                <label>Tags (comma separated)</label>
                <input type="text" id="tags-input" />
            </div>

            <div class="row two">
                <div class="field">
                    <label>Icon</label>
                    <div class="icon-grid">${iconButtons}</div>
                </div>
                <div class="field">
                    <label>Expiry</label>
                    <div class="row">
                        <label class="inline"><input type="checkbox" id="expires-check" /> Expires</label>
                        <input type="date" id="expiry-date" />
                    </div>
                </div>
            </div>

            <div class="section">
                <div class="section-head">
                    <h3>Attachments</h3>
                    <button class="btn" id="add-attachment">Add attachment</button>
                </div>
                ${attachmentRows.length ? attachmentRows : html`<div class="muted">No attachments.</div>`}
            </div>

            <div class="section">
                <h3>History (${s.history.length})</h3>
                ${historyRows.length ? historyRows : html`<div class="muted">No previous versions.</div>`}
            </div>

            <div class="actions">
                <button class="btn primary" id="save"><i class="codicon codicon-save"></i> Save</button>
                <span id="save-status" class="muted"></span>
            </div>
        </div>`,
    );

    populate();
}

/** Set input values via .value (never as HTML attributes). */
function populate(): void {
    if (!state) {
        return;
    }
    setValue('[data-field="title"]', state.title);
    setValue('[data-field="username"]', state.username);
    setValue('[data-field="password"]', state.password);
    setValue('[data-field="url"]', state.url);
    setValue('[data-field="notes"]', state.notes);
    setValue('#tags-input', state.tags.join(', '));
    (document.getElementById('password-input') as HTMLInputElement | null)?.setAttribute(
        'type',
        passwordVisible ? 'text' : 'password',
    );
    for (const [name, value] of Object.entries(state.customFields)) {
        const el = document.querySelector<HTMLInputElement>(`[data-custom-input="${cssEscape(name)}"]`);
        if (el) {
            el.value = value;
        }
        const nameEl = document.querySelector<HTMLInputElement>(`[data-rename-custom="${cssEscape(name)}"]`);
        if (nameEl) {
            nameEl.value = name;
        }
    }
    const groupSel = document.getElementById('group-select') as HTMLSelectElement | null;
    if (groupSel) {
        groupSel.value = state.groupUuid;
    }
    const expiresCheck = document.getElementById('expires-check') as HTMLInputElement | null;
    if (expiresCheck) {
        expiresCheck.checked = state.expires;
    }
    setValue('#expiry-date', toDateInputValue(state.expiryTime));
    applySaveState();
}

function setValue(selector: string, value: string): void {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (el) {
        el.value = value;
    }
}

function cssEscape(value: string): string {
    return value.replace(/["\\]/g, '\\$&');
}

// ── Drawing the form again without taking it from under the person ─────────

const TEXT_INPUTS = '[data-field], [data-custom-input], [data-rename-custom], #tags-input, #authkey-input';

/** A selector that finds the same input again after the form is drawn again. */
function selectorOf(el: Element): string | null {
    if (el.id) {
        return `#${el.id}`;
    }
    for (const attribute of ['data-field', 'data-custom-input', 'data-rename-custom']) {
        const value = el.getAttribute(attribute);
        if (value !== null) {
            return `[${attribute}="${cssEscape(value)}"]`;
        }
    }
    return null;
}

/**
 * The text in the form that the host does not have, by selector: a field typed into after the
 * `seen` messages the entry has taken in, tags and a custom field's name that are typed and
 * not committed, and an authenticator key that is typed and not set.
 */
function textNotWithHost(seen: number): Map<string, string> {
    const keep = new Map<string, string>();
    for (const el of document.querySelectorAll<HTMLInputElement>(TEXT_INPUTS)) {
        const selector = selectorOf(el);
        if (!selector) {
            continue;
        }
        if (el.hasAttribute('data-field') || el.hasAttribute('data-custom-input')) {
            if ((typedAt.get(selector) ?? 0) > seen) { keep.set(selector, el.value); }
        } else if (el.id === 'authkey-input') {
            if (el.value !== '' && el.value !== revealedKey) { keep.set(selector, el.value); }
        } else if (el.value !== drawnValue(el)) {
            // Typed and not committed, or committed in a message this entry has not taken in
            if (el.value !== committed.get(selector) || (typedAt.get(selector) ?? 0) > seen) { keep.set(selector, el.value); }
        }
    }
    // What the entry has taken in is the host's now, accepted or refused
    for (const selector of [...committed.keys()]) {
        if ((typedAt.get(selector) ?? 0) <= seen) { committed.delete(selector); }
    }
    return keep;
}

/** What the form showed in the tags field or a custom field's name when it was drawn. */
function drawnValue(el: HTMLInputElement): string {
    return el.id === 'tags-input' ? (state?.tags ?? []).join(', ') : el.getAttribute('data-rename-custom')!;
}

/**
 * Send the tags, or a custom field's new name, when the person is done with the field: on
 * "change", and on leaving a field whose text was put back after the form was drawn again,
 * for which a browser sends no "change". Returns whether `t` is such a field.
 */
function commitTyped(t: HTMLElement): boolean {
    const rename = t.getAttribute('data-rename-custom');
    if (t.id !== 'tags-input' && rename === null) {
        return false;
    }
    const input = t as HTMLInputElement;
    const selector = selectorOf(input)!;
    if (committed.has(selector) ? committed.get(selector) === input.value : input.value === drawnValue(input)) {
        return true; // the host has this already
    }
    if (rename === null) {
        post({ type: 'setTags', tags: input.value.split(',') });
    } else {
        const newName = input.value.trim();
        if (!newName || newName === rename) {
            input.value = rename; // an empty name is not one: the old name shows again
            return true;
        }
        post({ type: 'renameCustom', oldName: rename, newName });
    }
    committed.set(selector, input.value);
    typedAt.set(selector, sent);
    return true;
}

let redrawing = false;

/** Draw the form for the entry the host sent, and give back the focus, the caret, the scroll and the text the host does not have. */
function redraw(view: EntryView, seen: number): void {
    const keep = textNotWithHost(seen);
    const active = document.activeElement;
    const focused = active && app.contains(active) ? selectorOf(active) : null;
    let caret: [number, number] | null = null;
    try {
        const { selectionStart, selectionEnd } = active as HTMLInputElement;
        if (typeof selectionStart === 'number' && typeof selectionEnd === 'number') { caret = [selectionStart, selectionEnd]; }
    } catch { /* this kind of input has no caret */ }
    const scroll = window.scrollY;

    state = view;
    revealedKey = null; // a key shown before is hidden again
    // A browser may send "change" for a field it takes away while it is being typed into.
    // That is not the person committing what they typed: it is kept, and put back below.
    redrawing = true;
    try {
        render();
    } finally {
        redrawing = false;
    }

    for (const [selector, value] of keep) {
        setValue(selector, value);
    }
    const again = focused ? document.querySelector<HTMLInputElement>(focused) : null;
    if (again) {
        again.focus({ preventScroll: true });
        if (caret) {
            try { again.setSelectionRange(caret[0], caret[1]); } catch { /* this kind of input has no caret */ }
        }
    }
    window.scrollTo(window.scrollX, scroll);
}

// ── Events (delegated; no inline handlers - CSP forbids them) ───────────────

app.addEventListener('input', (e) => {
    const t = e.target as HTMLElement;
    const field = t.getAttribute('data-field');
    if (field) {
        post({ type: 'updateField', field, value: (t as HTMLInputElement).value });
        typedAt.set(selectorOf(t)!, sent);
        return;
    }
    const custom = t.getAttribute('data-custom-input');
    if (custom) {
        post({ type: 'updateCustom', name: custom, value: (t as HTMLInputElement).value });
        typedAt.set(selectorOf(t)!, sent);
    }
});

app.addEventListener('change', (e) => {
    if (redrawing) {
        return;
    }
    const t = e.target as HTMLElement;
    if (commitTyped(t)) {
        return;
    }
    if (t.id === 'group-select') {
        post({ type: 'moveToGroup', groupUuid: (t as HTMLSelectElement).value });
        return;
    }
    if (t.id === 'expires-check' || t.id === 'expiry-date') {
        const checked = (document.getElementById('expires-check') as HTMLInputElement).checked;
        const dateVal = (document.getElementById('expiry-date') as HTMLInputElement).value;
        const time = checked && dateVal ? new Date(dateVal + 'T23:59:59').getTime() : null;
        post({ type: 'setExpiry', expires: checked, time });
        return;
    }
});

app.addEventListener('focusout', (e) => {
    if (!redrawing) {
        commitTyped(e.target as HTMLElement);
    }
});

app.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest('button');
    if (!t) {
        return;
    }
    const copy = t.getAttribute('data-copy');
    if (copy) {
        post({ type: 'copy', what: copy });
        return;
    }
    const removeCustom = t.getAttribute('data-remove-custom');
    if (removeCustom) {
        post({ type: 'removeCustom', name: removeCustom });
        return;
    }
    const openAtt = t.getAttribute('data-open-attachment');
    if (openAtt) {
        post({ type: 'openAttachment', name: openAtt });
        return;
    }
    const saveAtt = t.getAttribute('data-save-attachment');
    if (saveAtt) {
        post({ type: 'saveAttachment', name: saveAtt });
        return;
    }
    const delAtt = t.getAttribute('data-delete-attachment');
    if (delAtt) {
        post({ type: 'deleteAttachment', name: delAtt });
        return;
    }
    const restore = t.getAttribute('data-restore');
    if (restore) {
        post({ type: 'restoreHistory', index: Number(restore) });
        return;
    }
    const icon = t.getAttribute('data-icon');
    if (icon !== null) {
        post({ type: 'setIcon', icon: Number(icon) });
        return;
    }
    switch (t.id) {
        case 'add-attachment':
            post({ type: 'addAttachment' });
            break;
        case 'toggle-password': {
            // Toggle the field type in place — a full render() would repopulate
            // from the (stale) local state and wipe any unsaved typed value.
            passwordVisible = !passwordVisible;
            const pwInput = document.getElementById('password-input') as HTMLInputElement | null;
            if (pwInput) {
                pwInput.type = passwordVisible ? 'text' : 'password';
            }
            const toggleBtn = document.getElementById('toggle-password') as HTMLButtonElement | null;
            if (toggleBtn) {
                toggleBtn.title = passwordVisible ? 'Hide password' : 'Show password';
                setHtml(toggleBtn, html`<i class="codicon codicon-${passwordVisible ? 'eye-closed' : 'eye'}"></i>`);
            }
            break;
        }
        case 'add-custom':
            // window.prompt is unavailable in webviews - the host shows the input box.
            post({ type: 'addCustomPrompt' });
            break;
        case 'set-totp': {
            const value = (document.getElementById('authkey-input') as HTMLInputElement)?.value;
            // The key that is shown is the one that is saved
            if (value && value !== revealedKey) {
                post({ type: 'setTotp', value });
            }
            break;
        }
        case 'toggle-authkey':
            // The key is a secret like the password: the host sends it when it is asked for
            if (revealedKey === null) {
                post({ type: 'revealTotp' });
            } else {
                showKey(null);
            }
            break;
        case 'remove-totp':
            post({ type: 'removeTotp' });
            break;
        case 'save':
            setSaving(true);
            post({ type: 'save' });
            break;
    }
});

/** Show the authenticator key the host sent, or hide it again. A key being typed is left as it is. */
function showKey(key: string | null): void {
    const input = document.getElementById('authkey-input') as HTMLInputElement | null;
    const toggle = document.getElementById('toggle-authkey') as HTMLButtonElement | null;
    if (!input || (input.value !== '' && input.value !== revealedKey)) {
        return;
    }
    revealedKey = key;
    input.value = key ?? '';
    if (toggle) {
        toggle.title = key === null ? 'Show authenticator key' : 'Hide authenticator key';
        setHtml(toggle, html`<i class="codicon codicon-${key === null ? 'eye' : 'eye-closed'}"></i>`);
    }
}

// ── Host → webview ──────────────────────────────────────────────────────────

window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
        case 'entry':
            dirty = Boolean(msg.dirty);
            redraw(msg.view as EntryView, typeof msg.seen === 'number' ? msg.seen : sent);
            break;
        case 'authenticatorKey':
            showKey(String(msg.value ?? ''));
            break;
        case 'authenticatorKeySaved':
            // The key that was typed is the entry's now
            setValue('#authkey-input', '');
            break;
        case 'dirty':
            dirty = Boolean(msg.dirty);
            applySaveState();
            break;
        case 'saveDone':
            setSaving(false);
            break;
        case 'totp': {
            const code = document.getElementById('totp-code');
            const remaining = document.getElementById('totp-remaining');
            if (code) {
                code.textContent = String(msg.code);
            }
            if (remaining) {
                remaining.textContent = `${msg.remaining}s`;
            }
            break;
        }
        case 'saved': {
            dirty = false;
            applySaveState();
            const status = document.getElementById('save-status');
            if (status) {
                status.textContent = 'Saved.';
                setTimeout(() => {
                    if (status && !dirty) {
                        status.textContent = '';
                    }
                }, 2000);
            }
            break;
        }
    }
});

post({ type: 'ready' });
