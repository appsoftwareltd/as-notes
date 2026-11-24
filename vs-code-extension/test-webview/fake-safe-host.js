/*
 * Stands in for SafeEditorPanel: holds one sample entry and a draft of it, and answers each
 * message as the panel does. Dialogs the panel would open (a new field's name, a file picker)
 * answer at once with sample values. A save takes ?save=<ms> (default 30).
 */
(function () {
    const params = new URLSearchParams(location.search);
    if (params.get('theme') === 'light') document.documentElement.classList.add('vscode-light');
    const saveMs = Number(params.get('save') ?? 30);
    const copy = (v) => JSON.parse(JSON.stringify(v));
    const post = (m) => window.postMessage(copy(m), '*');

    const groups = [{ uuid: 'g1', path: 'Sample' }, { uuid: 'g2', path: 'Sample / Email <b>' }];
    const entry = {
        values: { Title: 'Mail <img src=x onerror="window.__injected=1">', UserName: 'sample.user', Password: 'correct horse', URL: 'https://example.test', Notes: 'Line one\nLine two', 'PIN "quoted"': '1234', constructor: 'x' },
        tags: ['home', 'mail'], icon: 0, expires: false, expiryTime: null, groupUuid: 'g1', attachments: ['codes.txt'],
    };
    const standard = ['Title', 'UserName', 'Password', 'URL', 'Notes', 'otp'];
    const host = {
        entry, draft: copy(entry), dirty: false, edits: 0, saves: 0, asked: 0, history: [copy(entry)],
        view() {
            const d = this.draft;
            return {
                uuid: 'e1', title: d.values.Title ?? '', username: d.values.UserName ?? '', password: d.values.Password ?? '', url: d.values.URL ?? '', notes: d.values.Notes ?? '',
                customFields: Object.fromEntries(Object.entries(d.values).filter(([n]) => !standard.includes(n))),
                tags: d.tags, attachmentNames: d.attachments, totp: d.values.otp ? { digits: 6, period: 30, algorithm: 'SHA1' } : null, authenticatorKey: d.values.otp ?? '',
                historyCount: this.history.length, history: this.history.map((h, index) => ({ index, title: h.values.Title, username: h.values.UserName, modified: 0 })),
                expires: d.expires, expiryTime: d.expiryTime, icon: d.icon, groupUuid: d.groupUuid, groups,
            };
        },
        send() { post({ type: 'entry', view: this.view(), dirty: this.dirty }); },
        changed(send) { this.edits++; this.dirty = true; post({ type: 'dirty', dirty: true }); if (send) this.send(); },
        totp() { if (this.draft.values.otp) post({ type: 'totp', code: '123456', remaining: 17, period: 30 }); },
        handle(m) {
            const d = this.draft;
            const has = (n) => Object.hasOwn(d.values, n);
            switch (m.type) {
                case 'ready': this.send(); this.totp(); break;
                case 'updateField': d.values[{ title: 'Title', username: 'UserName', password: 'Password', url: 'URL', notes: 'Notes' }[m.field]] = m.value; this.changed(); break;
                case 'updateCustom': d.values[m.name] = m.value; this.changed(); break;
                case 'addCustomPrompt': { const name = `Field ${++this.asked}`; if (!has(name)) { d.values[name] = ''; this.changed(true); } break; }
                case 'removeCustom': if (has(m.name)) { delete d.values[m.name]; this.changed(true); } break;
                case 'renameCustom':
                    if (m.newName && !has(m.newName) && has(m.oldName)) { d.values[m.newName] = d.values[m.oldName]; delete d.values[m.oldName]; this.changed(); }
                    this.send();
                    break;
                case 'setTags': d.tags = m.tags.map((t) => t.trim()).filter(Boolean); this.changed(); break;
                case 'setIcon': d.icon = m.icon; this.changed(true); break;
                case 'setExpiry': d.expires = m.expires; d.expiryTime = m.time; this.changed(); break;
                case 'moveToGroup': d.groupUuid = m.groupUuid; this.changed(); break;
                case 'setTotp': if (/^[A-Z2-7 ]{8,}$/i.test(m.value)) { d.values.otp = `otpauth://totp/Sample?secret=${m.value.replace(/ /g, '')}`; this.changed(true); this.totp(); } break;
                case 'removeTotp': delete d.values.otp; this.changed(true); break;
                case 'restoreHistory': { const v = this.history[m.index]; if (v) { d.values = copy(v.values); d.tags = copy(v.tags); this.changed(true); } break; }
                case 'addAttachment': { const n = `file ${++this.asked}.txt`; d.attachments.push(n); this.changed(true); break; }
                case 'deleteAttachment': d.attachments = d.attachments.filter((n) => n !== m.name); this.changed(true); break;
                case 'save': {
                    const edits = this.edits;
                    if (this.dirty) { this.history.push(copy(this.entry)); this.history = this.history.slice(-5); this.entry = copy(d); }
                    setTimeout(() => {
                        this.saves++;
                        if (this.edits === edits) { this.draft = copy(this.entry); this.dirty = false; this.send(); post({ type: 'saved' }); }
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
    window.acquireVsCodeApi = () => ({
        postMessage(m) {
            window.__sent.push(copy(m));
            setTimeout(() => host.handle(m), 0);
        },
    });
})();
