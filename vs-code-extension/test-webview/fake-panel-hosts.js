/*
 * Stand-ins for the extension side of the sidebar webviews: TaskPanelProvider (tasks),
 * SearchPanelProvider (search) and CalendarPanelProvider (calendar). The page sets
 * window.__view before loading this file. Each host holds sample data, sends it the way the
 * provider does, and answers the messages that change it. Every message the webview sends is
 * kept in window.__sent; window.__host.send(type, payload) sends the webview a message.
 */
(function () {
    const view = window.__view;
    const params = new URLSearchParams(location.search);
    if (params.get('theme') === 'light') document.documentElement.classList.add('vscode-light');
    const post = (message) => window.postMessage(JSON.parse(JSON.stringify(message)), '*');

    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = new Date();

    const tasks = [
        { id: 1, source_page_id: 1, pagePath: 'Projects/Garden plan.md', pageTitle: 'Garden plan', line: 3, text: 'Order seeds #P1', done: false, priority: 1, waiting: false, dueDate: iso(today), completionDate: null },
        { id: 2, source_page_id: 1, pagePath: 'Projects/Garden plan.md', pageTitle: 'Garden plan', line: 4, text: 'Build the raised bed', done: false, priority: 2, waiting: true, dueDate: null, completionDate: null },
        { id: 3, source_page_id: 2, pagePath: 'Journal/2026-01-05.md', pageTitle: '2026-01-05', line: 1, text: 'Call the supplier', done: true, priority: null, waiting: false, dueDate: null, completionDate: '2026-01-05' },
        { id: 4, source_page_id: 3, pagePath: 'Reading list.md', pageTitle: 'Reading list', line: 7, text: 'Finish chapter 3 #P3', done: false, priority: 3, waiting: false, dueDate: '2026-03-01', completionDate: null },
    ];
    const entries = [
        { label: 'Garden plan', detail: 'Projects/Garden plan.md', pagePath: 'Projects/Garden plan.md', pageFileName: 'Garden plan', kind: 'page' },
        // As SearchPanelProvider sends an alias: the page it leads to, under the file name the alias makes
        { label: 'Seed catalogue', detail: '→ Garden plan', pagePath: 'Projects/Garden plan.md', pageFileName: 'Seed catalogue', kind: 'alias' },
        { label: 'Reading list', detail: 'Reading list.md', pagePath: 'Reading list.md', pageFileName: 'Reading list', kind: 'page' },
        { label: 'Supplier contacts', detail: 'not yet written', pagePath: '', pageFileName: 'Supplier contacts', kind: 'forward' },
    ];
    const journalDates = [iso(today), iso(new Date(today.getFullYear(), today.getMonth(), 1))];

    const host = {
        tasks,
        entries,
        journalDates,
        toggled: {},
        send(type, payload) { post({ type, ...payload }); },
        handle(m) {
            if (view === 'tasks' && m.type === 'toggleTask') {
                this.toggled[`${m.pagePath}:${m.line}`] = Date.now();
                const t = this.tasks.find((x) => x.pagePath === m.pagePath && x.line === m.line);
                if (t) { t.done = !t.done; t.completionDate = t.done ? iso(today) : null; }
                this.send('update', { tasks: this.tasks });
            }
            if (view === 'calendar' && m.type === 'ready') this.send('journalDates', { dates: this.journalDates });
        },
    };

    window.__cspViolation = null;
    document.addEventListener('securitypolicyviolation', (e) => { if (!e.blockedURI.startsWith('data')) window.__cspViolation = `${e.violatedDirective} ${e.blockedURI}`; });
    window.__sent = [];
    window.__host = host;
    window.acquireVsCodeApi = () => ({
        postMessage(m) {
            window.__sent.push(JSON.parse(JSON.stringify(m)));
            setTimeout(() => host.handle(m), 0);
        },
        getState() { return undefined; },
        setState() {},
    });
    // The task and search providers send their data once the view has loaded
    window.addEventListener('load', () => {
        if (view === 'tasks') host.send('update', { tasks: host.tasks });
        if (view === 'search') host.send('update', { entries: host.entries });
    });
})();
