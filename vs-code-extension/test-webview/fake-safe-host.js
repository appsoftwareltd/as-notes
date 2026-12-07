/*
 * Stands in for SafeEditorPanel: holds one sample entry and a draft of it, and answers each
 * message as the panel does: the authenticator key only when it is asked for, a value sent under
 * a field's old name given to the renamed field, and with each entry the number of the
 * editor's messages it has taken in. Dialogs the panel would open (a new field's name, a file
 * picker) answer at once with sample values. A save takes ?save=<ms> (default 30), and
 * ?key=1 gives the entry an authenticator key. The panel's own handling is tested in
 * src/test/SafeEditorPanel.test.ts and SafeSession.property.test.ts.
 *
 * For tests and Bombadil's rules: window.__sent holds every message the editor sent,
 * window.__typed the text a person last typed into each field (by an input event, whatever the
 * editor did with it), and window.__asked whether they asked to see the password and the key.
 */
(function () {
    const params = new URLSearchParams(location.search);
    if (params.get('theme') === 'light') document.documentElement.classList.add('vscode-light');
    const saveMs = Number(params.get('save') ?? 30);
    const copy = (v) => JSON.parse(JSON.stringify(v));
    const post = (m) => window.postMessage(copy(m), '*');

    const groups = [{ uuid: 'g1', path: 'Sample' }, { uuid: 'g2', path: 'Sample / Email <b>' }];
    const SECRET_KEY = 'otpauth://totp/Sample?secret=JBSWY3DPEHPK3PXP';
    const entry = {
        values: { Title: 'Mail <img src=x onerror="window.__injected=1">', UserName: 'sample.user', Password: 'correct horse', URL: 'https://example.test', Notes: 'Line one\nLine two', 'PIN "quoted"': '1234', constructor: 'x', ...(params.get('key') === '1' ? { otp: SECRET_KEY } : {}) },
        tags: ['home', 'mail'], icon: 0, expires: false, expiryTime: null, groupUuid: 'g1', attachments: ['codes.txt'],
    };
    const standard = ['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp'];
    const host = {
        entry, draft: copy(entry), dirty: false, edits: 0, saves: 0, asked: 0, received: 0, renamed: {}, history: [copy(entry)],
        view() {
            const d = this.draft;
            return {
                uuid: 'e1', title: d.values.Title ?? '', username: d.values.UserName ?? '', password: d.values.Password ?? '', url: d.values.URL ?? '', notes: d.values.Notes ?? '',
                customFields: Object.fromEntries(Object.entries(d.values).filter(([n]) => !standard.includes(n))),
                tags: d.tags, attachmentNames: d.attachments, totp: d.values.otp ? { digits: 6, period: 30, algorithm: 'SHA1' } : null, hasAuthenticatorKey: Boolean(d.values.otp),
                historyCount: this.history.length, history: this.history.map((h, index) => ({ index, title: h.values.Title, username: h.values.UserName, modified: 0 })),
                expires: d.expires, expiryTime: d.expiryTime, icon: d.icon, groupUuid: d.groupUuid, groups,
            };
        },
        send() { post({ type: 'entry', view: this.view(), dirty: this.dirty, seen: this.received }); },
        changed(send) { this.edits++; this.dirty = true; post({ type: 'dirty', dirty: true }); if (send) this.send(); },
        totp() { if (this.draft.values.otp) post({ type: 'totp', code: '123456', remaining: 17, period: 30 }); },
        handle(m) {
            this.received = m.type === 'ready' ? 1 : this.received + 1;
            const d = this.draft;
            const has = (n) => Object.hasOwn(d.values, n);
            switch (m.type) {
                case 'ready': this.send(); this.totp(); break;
                case 'updateField': d.values[{ title: 'Title', username: 'UserName', password: 'Password', url: 'URL', notes: 'Notes' }[m.field]] = m.value; this.changed(); break;
                case 'updateCustom': {
                    const name = has(m.name) ? m.name : this.renamed[m.name];
                    if (name !== undefined && has(name)) { d.values[name] = m.value; this.changed(name !== m.name); }
                    break;
                }
                case 'addCustomPrompt': { const name = `Field ${++this.asked}`; if (!has(name)) { d.values[name] = ''; delete this.renamed[name]; this.changed(true); } break; }
                case 'removeCustom': if (has(m.name)) { delete d.values[m.name]; this.changed(true); } break;
                case 'renameCustom':
                    if (m.newName && !has(m.newName) && has(m.oldName)) {
                        d.values[m.newName] = d.values[m.oldName];
                        delete d.values[m.oldName];
                        for (const from of Object.keys(this.renamed)) { if (this.renamed[from] === m.oldName) this.renamed[from] = m.newName; }
                        this.renamed[m.oldName] = m.newName;
                        delete this.renamed[m.newName];
                        this.changed();
                    }
                    this.send();
                    break;
                case 'setTags': d.tags = m.tags.map((t) => t.trim()).filter(Boolean); this.changed(); break;
                case 'setIcon': d.icon = m.icon; this.changed(true); break;
                case 'setExpiry': d.expires = m.expires; d.expiryTime = m.time; this.changed(); break;
                case 'moveToGroup': d.groupUuid = m.groupUuid; this.changed(); break;
                case 'setTotp': if (/^[A-Z2-7 ]{8,}$/i.test(m.value)) { d.values.otp = `otpauth://totp/Sample?secret=${m.value.replace(/ /g, '')}`; post({ type: 'authenticatorKeySaved' }); this.changed(true); this.totp(); } break;
                case 'revealTotp': post({ type: 'authenticatorKey', value: d.values.otp ?? '' }); break;
                case 'removeTotp': delete d.values.otp; this.changed(true); break;
                case 'restoreHistory': { const v = this.history[m.index]; if (v) { d.values = copy(v.values); d.tags = copy(v.tags); window.__typed = {}; this.changed(true); } break; }
                case 'addAttachment': { const n = `file ${++this.asked}.txt`; d.attachments.push(n); this.changed(true); break; }
                case 'deleteAttachment': d.attachments = d.attachments.filter((n) => n !== m.name); this.changed(true); break;
                case 'save': {
                    const edits = this.edits;
                    if (this.dirty) { this.history.push(copy(this.entry)); this.history = this.history.slice(-5); this.entry = copy(d); }
                    setTimeout(() => {
                        this.saves++;
                        // The entry is sent either way: the history has a new version, and the editor keeps what was typed
                        const typedMeanwhile = this.edits !== edits;
                        if (!typedMeanwhile) { this.draft = copy(this.entry); this.dirty = false; }
                        this.send();
                        if (!typedMeanwhile) post({ type: 'saved' });
                        post({ type: 'saveDone' });
                    }, saveMs);
                    break;
                }
            }
        },
    };
    window.__cspViolation = null;
    document.addEventListener('securitypolicyviolation', (e) => { if (!e.blockedURI.startsWith('data')) window.__cspViolation = `${e.violatedDirective} ${e.blockedURI}`; });
    window.__sent = [];
    window.__host = host;
    // What a person does, recorded apart from the editor's own code
    window.__typed = {};
    window.__asked = { password: false, key: false };
    document.addEventListener('input', (e) => {
        const field = e.target.getAttribute?.('data-field');
        if (field) window.__typed[field] = e.target.value;
    }, true);
    document.addEventListener('click', (e) => {
        if (e.target.closest?.('#toggle-password')) window.__asked.password = !window.__asked.password;
        if (e.target.closest?.('#toggle-authkey')) window.__asked.key = !window.__asked.key;
    }, true);
    // The editor hides a key it was showing when it draws the form again: with the entry it is
    // sent, not before. This listener is added before the editor's, so it runs first.
    window.addEventListener('message', (e) => { if (e.data?.type === 'entry') window.__asked.key = false; });
    window.acquireVsCodeApi = () => ({
        postMessage(m) {
            window.__sent.push(copy(m));
            setTimeout(() => host.handle(m), 0);
        },
    });
})();
