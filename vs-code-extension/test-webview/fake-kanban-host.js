/*
 * A stand-in for KanbanEditorPanel (src/KanbanEditorPanel.ts), the extension side of the kanban
 * webview, on the page the panel itself builds (test-webview/render-providers.ts). It keeps one
 * board in memory, answers the webview's messages the way the panel does, and sends the new
 * state back after each change, as the panel does when its store changes: the cards in sort
 * order, a card edit applied to the fields it names, a lane the board does not have refused.
 * Where the panel asks VS Code for input (a lane name, a confirmation), this host uses fixed
 * answers so no dialog opens. The panel's own handling is tested in
 * src/test/KanbanEditorPanel.test.ts.
 *
 * The sample board holds markup in a card, a person, a label and the board's name, so a rule
 * can count the elements it would make if it were drawn as HTML.
 *
 * Every message the webview sends is kept in window.__sent for tests to read.
 * window.__untouchedSent lists the fields a card edit carried that the person did not touch in
 * the dialog (found by watching their typing and clicks, apart from the webview's own code).
 * window.__host.state is the board; window.__host.setState(s) replaces it and sends it.
 * window.__host.externalChange() adds a card and externalEdit(id, fields) changes one, as a
 * card file written outside the board does.
 */
(function () {
    const PROTECTED = ['todo', 'done'];
    const now = () => new Date().toISOString();
    let counter = 0;

    function sampleBoard() {
        const t = '2026-01-05T10:00:00.000Z';
        const card = (id, title, lane, order, extra) => ({ id, title, lane, created: t, updated: t, slug: id, sortOrder: order, ...extra });
        return {
            boardSlug: 'sample-board',
            assetBaseUri: '',
            config: { name: 'Sample Board <b>&</b>', lanes: ['todo', 'doing', 'review', 'done'], users: ['Alex Sample', 'Sam Example', 'Pat <img src=x onerror="window.__injected=1">'], labels: ['design', 'bug', 'docs', '<b>bold</b>'] },
            cards: [
                card('card-1', 'Write the onboarding guide', 'todo', 1, { priority: 'p2', labels: ['docs'], assignee: 'Alex Sample' }),
                card('card-2', 'Fix the sidebar overflow', 'todo', 2, { priority: 'p1', labels: ['bug'], dueDate: '2026-02-01' }),
                card('card-3', 'Review the colour tokens', 'doing', 1, { labels: ['design'], description: 'Compare light and dark themes.' }),
                card('card-4', 'Ship release notes', 'done', 1, { waiting: true, assignee: 'Sam <b>Example</b>', labels: ['<i>late</i>'], description: '<img src=x onerror="window.__injected=1">', parsedEntries: [{ date: '2026-01-06', title: '<b>Rang</b>', body: '<img src=x onerror="window.__injected=1">' }] }),
            ],
        };
    }

    const params = new URLSearchParams(location.search);
    if (params.get('theme') === 'light') document.documentElement.classList.add('vscode-light');
    const host = {
        state: params.get('board') === 'none' ? { ...sampleBoard(), boardSlug: '' } : sampleBoard(),
        send() {
            const state = JSON.parse(JSON.stringify(this.state));
            // As KanbanEditorPanel._sendState: by sort order, and by creation for a card that has none
            const order = (c) => c.sortOrder ?? Date.parse(c.created);
            state.cards.sort((a, b) => order(a) - order(b));
            window.postMessage({ type: 'stateUpdate', state }, '*');
        },
        setState(next) {
            this.state = next;
            this.send();
        },
        card(id) {
            return this.state.cards.find((c) => c.id === id);
        },
        endOfLane(lane) {
            const orders = this.state.cards.filter((c) => c.lane === lane).map((c) => c.sortOrder ?? Date.parse(c.created));
            return orders.length ? Math.max(...orders) + 1 : 1;
        },
        /** A card file changed outside the webview (another window, a sync, an agent): a new card appears. */
        externalChange() {
            counter += 1;
            const lane = this.state.config.lanes[counter % Math.max(1, this.state.config.lanes.length)] || 'todo';
            this.state.cards.push({ id: `ext-${counter}`, slug: `ext-${counter}`, title: `Added elsewhere ${counter}`, lane, created: now(), updated: now(), sortOrder: this.endOfLane(lane) });
            this.send();
        },
        /** A card file changed outside the webview: some of its fields are different now. */
        externalEdit(id, fields) {
            const c = this.card(id);
            if (c) Object.assign(c, { updated: now() }, fields);
            this.send();
        },
        handle(m) {
            const s = this.state;
            const has = (field) => Object.prototype.hasOwnProperty.call(m, field);
            switch (m.type) {
                case 'ready':
                    return this.send();
                case 'createCard': {
                    const title = (m.title ?? '').trim();
                    if (!title) return;
                    const lane = m.lane || s.config.lanes[0] || 'todo';
                    counter += 1;
                    s.cards.push({
                        id: `new-${counter}`, slug: `new-${counter}`, title, lane, created: now(), updated: now(),
                        sortOrder: this.endOfLane(lane), priority: m.priority, assignee: m.assignee, labels: m.labels,
                        dueDate: m.dueDate, description: (m.description ?? '').trim(), waiting: m.waiting ? true : undefined,
                    });
                    return this.send();
                }
                case 'moveCard': {
                    const c = this.card(m.cardId);
                    if (!c) return;
                    if (!s.config.lanes.includes(m.lane)) return this.send();
                    if (typeof m.sortOrder === 'number') c.sortOrder = m.sortOrder;
                    c.lane = m.lane;
                    return this.send();
                }
                case 'deleteCard':
                    s.cards = s.cards.filter((c) => c.id !== m.cardId);
                    return this.send();
                case 'archiveCard': {
                    const c = this.card(m.cardId);
                    if (c) c.lane = 'archive';
                    return this.send();
                }
                case 'updateCardMeta': {
                    const c = this.card(m.cardId);
                    if (!c) return;
                    // The fields the message names, and null for one that was emptied
                    for (const field of ['priority', 'assignee', 'labels', 'dueDate']) {
                        if (has(field)) c[field] = m[field] ?? undefined;
                    }
                    if (has('waiting')) c.waiting = m.waiting ? true : undefined;
                    if (typeof m.description === 'string') c.description = m.description.trim();
                    if (has('lane') && s.config.lanes.includes(m.lane)) c.lane = m.lane;
                    return this.send();
                }
                case 'addLane': {
                    counter += 1;
                    s.config.lanes.push(`lane-${counter}`);
                    return this.send();
                }
                case 'removeLane':
                    if (PROTECTED.includes(m.laneId)) return;
                    s.cards = s.cards.filter((c) => c.lane !== m.laneId);
                    s.config.lanes = s.config.lanes.filter((l) => l !== m.laneId);
                    return this.send();
                case 'renameLane': {
                    if (PROTECTED.includes(m.laneId) || !s.config.lanes.includes(m.laneId)) return;
                    counter += 1;
                    const renamed = `${m.laneId}-${counter}`;
                    s.config.lanes = s.config.lanes.map((l) => (l === m.laneId ? renamed : l));
                    s.cards.forEach((c) => { if (c.lane === m.laneId) c.lane = renamed; });
                    return this.send();
                }
                case 'moveLane': {
                    const from = s.config.lanes.indexOf(m.sourceLaneId);
                    const to = s.config.lanes.indexOf(m.targetLaneId);
                    if (from === -1 || to === -1 || from === to) return;
                    const [moved] = s.config.lanes.splice(from, 1);
                    s.config.lanes.splice(to, 0, moved);
                    return this.send();
                }
                case 'addUser':
                    if (m.name && !s.config.users.includes(m.name)) s.config.users.push(m.name);
                    return this.send();
                case 'addLabel':
                    if (m.name && !s.config.labels.includes(m.name)) s.config.labels.push(m.name);
                    return this.send();
                default:
                    // selectBoard, openCardFile, addAsset, openAsset, removeAsset: VS Code UI, nothing to do here
                    return;
            }
        },
    };

    // A dialog that is closed with nothing saved starts again with nothing touched
    new MutationObserver((records) => {
        if (records.some((r) => r.target.id === 'modal-backdrop' && r.target.hasAttribute('hidden'))) touched.clear();
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
    window.__cspViolation = null;
    document.addEventListener('securitypolicyviolation', (e) => { if (!e.blockedURI.startsWith('data')) window.__cspViolation = `${e.violatedDirective} ${e.blockedURI}`; });
    window.__sent = [];
    window.__host = host;

    // Which fields of the card dialog the person touched since it opened: by typing, choosing,
    // ticking, or pressing one of the buttons and lists that set a field.
    const touched = new Set();
    const FIELD_OF = { 'modal-description': 'description', 'modal-lane': 'lane', 'modal-priority': 'priority', 'modal-assignee': 'assignee', 'modal-duedate': 'dueDate', 'modal-waiting': 'waiting', 'modal-label-input': 'labels' };
    const touch = (e) => {
        const t = e.target;
        if (!(t instanceof Element)) return;
        if (FIELD_OF[t.id]) touched.add(FIELD_OF[t.id]);
        if (t.closest('#assignee-ac-dropdown')) touched.add('assignee');
        if (t.closest('#label-ac-dropdown, #btn-add-label-tag, [data-remove-tag]')) touched.add('labels');
        if (t.closest('#datepicker-popup, #datepicker-clear')) touched.add('dueDate');
    };
    for (const type of ['input', 'change', 'click', 'mousedown', 'keydown']) document.addEventListener(type, touch, true);
    window.__untouchedSent = [];
    window.acquireVsCodeApi = () => ({
        postMessage(m) {
            if (m.type === 'updateCardMeta') {
                window.__untouchedSent.push(...Object.keys(m).filter((k) => k !== 'type' && k !== 'cardId' && !touched.has(k)));
            }
            // The dialog closes with a save, and the next one starts with nothing touched
            if (m.type === 'updateCardMeta' || m.type === 'createCard') touched.clear();
            window.__sent.push(JSON.parse(JSON.stringify(m)));
            // The panel answers asynchronously, as VS Code delivers messages
            setTimeout(() => host.handle(m), 0);
        },
        getState() { return undefined; },
        setState() {},
    });
})();
