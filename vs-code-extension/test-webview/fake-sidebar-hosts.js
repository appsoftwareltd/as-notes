/*
 * Stand-ins for the extension side of the locked-safe view (SafeLockedViewProvider), the kanban
 * sidebar (KanbanSidebarProvider) and the backlinks panel (BacklinkPanelProvider). The page's
 * name in the address says which. Commands that open a dialog in VS Code answer at once.
 *
 * For tests and Bombadil's rules, recorded apart from the views' own code: window.__sent holds
 * every message a view sent, window.__pressed the action of every button pressed in the locked
 * view, and window.__clicked the file and line of every place clicked in the backlinks panel.
 * On the backlinks page window.__notes holds the sample notes (server.mjs adds them).
 */
(function () {
    const params = new URLSearchParams(location.search);
    if (params.get('theme') === 'light') document.documentElement.classList.add('vscode-light');
    const post = (m) => window.postMessage(JSON.parse(JSON.stringify(m)), '*');
    const name = location.pathname.split('/').at(-1).replace('.html', '');

    const locked = {
        state: {
            pro: params.get('pro') !== '0',
            safePath: params.get('safe') === 'none' ? null : '/home/sample/safes/<b>mine.kdbx',
            safeMissing: params.get('missing') === '1',
            keyFilePath: params.get('key') === '1' ? 'D:\\keys\\sample.keyx' : null,
            keyFileMissing: params.get('missing') === '1',
        },
        send() { post({ type: 'state', state: this.state }); },
        handle(m) {
            const s = this.state;
            if (m.type === 'selectKeyFile') s.keyFilePath = '/media/usb/key.keyx';
            if (m.type === 'clearKeyFile') s.keyFilePath = null;
            if (m.type === 'selectSafe' || m.type === 'create') s.safePath = '/home/sample/new.kdbx';
            if (m.type === 'licence') s.pro = true;
            this.send();
        },
    };
    const sidebar = {
        boards: [{ slug: 'team-plan', name: 'Team Plan' }, { slug: 'home', name: 'Home & <i>garden</i>' }, { slug: 'reading', name: 'Reading' }],
        current: params.get('board') === 'none' ? '' : 'team-plan',
        made: 0,
        send() {
            const board = this.boards.find((b) => b.slug === this.current);
            post({ type: 'stateUpdate', state: { boardSlug: this.current, boardName: board?.name ?? '', laneSummary: [], boardCount: this.boards.length, boardList: this.boards } });
        },
        handle(m) {
            if (m.type === 'switchBoard') this.current = m.slug;
            if (m.type === 'selectBoard') this.current = this.boards[0]?.slug ?? '';
            if (m.type === 'createBoard') { const n = ++this.made; this.boards.push({ slug: `board-${n}`, name: `Board ${n}` }); this.current = `board-${n}`; }
            if (m.type === 'deleteBoard') { this.boards = this.boards.filter((b) => b.slug !== this.current); this.current = this.boards[0]?.slug ?? ''; }
            if (m.type === 'renameBoard') { const b = this.boards.find((x) => x.slug === this.current); if (b) b.name = `${b.name}.`.slice(-40); }
            this.send();
        },
    };
    const backlinks = {
        handle(m) {
            const next = new URLSearchParams(location.search);
            if (m.command === 'toggleGroupMode') next.set('grouped', m.groupByChain ? '1' : '0');
            else if (m.command === 'toggleContextWrap') next.set('wrap', m.wrapContext ? '1' : '0');
            else return;
            location.search = next.toString(); // the provider sets the panel's HTML anew
        },
    };
    const host = { 'safe-locked': locked, 'kanban-sidebar': sidebar, backlinks, mermaid: { handle() { } } }[name];
    window.__cspViolation = null;
    document.addEventListener('securitypolicyviolation', (e) => { if (!e.blockedURI.startsWith('data')) window.__cspViolation = `${e.violatedDirective} ${e.blockedURI}`; });
    window.__sent = [];
    window.__host = host;
    window.__pressed = [];
    window.__clicked = [];
    document.addEventListener('click', (e) => {
        const button = e.target.closest?.('[data-action]');
        if (button && name === 'safe-locked') window.__pressed.push(button.getAttribute('data-action'));
        const place = e.target.closest?.('[data-navigate]');
        if (place) window.__clicked.push({ pagePath: place.getAttribute('data-navigate'), line: Number(place.getAttribute('data-line')) });
    }, true);
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem('state')); } catch { /* none */ }
    window.acquireVsCodeApi = () => ({
        postMessage(m) {
            window.__sent.push(JSON.parse(JSON.stringify(m)));
            setTimeout(() => host.handle(m), 0);
        },
        getState() { return saved; },
        setState(s) { saved = s; try { sessionStorage.setItem('state', JSON.stringify(s)); } catch { /* per viewer only */ } },
    });
    // The locked view's provider sends its state as soon as it has set the HTML
    if (name === 'safe-locked') window.addEventListener('load', () => locked.send());
})();
