/**
 * Rules for the tasks view (`npm run verify:ui -- tasks`), on the page the view's own provider builds (/test-webview/provider/tasks.html). The fake
 * provider ticks tasks, and another program changes them now and then.
 *
 * Once a tick's one second of grace is over, the list shows exactly the host's tasks that pass
 * the switches and the page filter, each once, under groups whose counts add up, and the summary
 * line says how many.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type Task = { pagePath: string; pageTitle: string; line: number; text: string; done: boolean; waiting: boolean };
type Host = { tasks: Task[]; toggled: Record<string, number> };

const listMatchesHost = extract((state) => {
    const doc = state.document;
    const host = (state.window as unknown as { __host?: Host }).__host;
    const todoOnly = doc.getElementById('chk-todo-only') as HTMLInputElement | null;
    if (!host || !todoOnly) return true;
    // A task just ticked stays in view for a second, shown as done: leave it out
    const fresh = (path: string, line: string | number) => Date.now() - (host.toggled[`${path}:${line}`] ?? 0) < 1300;
    const waitingOnly = doc.getElementById('chk-waiting-only') as HTMLInputElement;
    const filter = (doc.getElementById('page-filter') as HTMLInputElement).value.toLowerCase();
    const wanted = host.tasks.filter((t) => (!todoOnly.checked || !t.done) && (!waitingOnly.checked || t.waiting) && t.pageTitle.toLowerCase().includes(filter));
    const key = (path: string, line: string | number, done: boolean) => `${path}:${line}:${done}`;
    const expected = wanted.filter((t) => !fresh(t.pagePath, t.line)).map((t) => key(t.pagePath, t.line, t.done)).sort();
    const shown = [...doc.querySelectorAll<HTMLElement>('.task-row')].filter((r) => !fresh(r.dataset.pagePath!, r.dataset.line!)).map((r) => key(r.dataset.pagePath!, r.dataset.line!, r.classList.contains('task-done'))).sort();
    if (JSON.stringify(expected) !== JSON.stringify(shown)) return false;

    const groupsAddUp = [...doc.querySelectorAll('.group')].every((g) => Number(g.querySelector('.group-count')!.textContent) === g.querySelectorAll('.task-row').length);
    if (Object.keys(host.toggled).some((k) => Date.now() - host.toggled[k]! < 1300)) return groupsAddUp;
    const open = wanted.filter((t) => !t.done).length;
    const summary = todoOnly.checked ? `${open} task${open === 1 ? '' : 's'}` : `${open} open · ${wanted.length - open} done`;
    return groupsAddUp && doc.querySelector('.task-summary')!.textContent === summary;
});
export const listFollowsHost = always(now(() => !listMatchesHost.current).implies(eventually(() => listMatchesHost.current).within(300, 'milliseconds')));

/** The clear button is there exactly when there is a filter to clear. */
const clearButton = extract((state) => {
    const filter = state.document.getElementById('page-filter') as HTMLInputElement | null;
    const clear = state.document.getElementById('btn-page-filter-clear');
    return !filter || !clear || (clear.getClientRects().length > 0) === (filter.value !== '');
});
export const clearOnlyWhenFiltered = always(() => clearButton.current);

const oneGrouping = extract((state) => {
    const pills = state.document.querySelectorAll('[data-groupby]');
    return pills.length === 0 || state.document.querySelectorAll('.pill-active').length === 1;
});
export const exactlyOneGrouping = always(() => oneGrouping.current);

/** Another program adds, ticks, moves and removes tasks. */
const externalChange = registerCustomAction('externalChange', async (_document: Document, window: Window, n: number, m: number) => {
    const host = (window as unknown as { __host: Host & { send(type: string, payload: unknown): void; added?: number } }).__host;
    const t = host.tasks[n % Math.max(1, host.tasks.length)];
    if (m === 0 && host.tasks.length < 30) {
        host.added = (host.added ?? 0) + 1;
        const names = ['Garden plan', 'A <img src=x onerror="window.__injected=1"> page', "Reader's \"list\"", '日記'];
        const title = names[n % names.length]!;
        host.tasks.push({ pagePath: `${title}.md`, pageTitle: title, line: 100 + host.added, text: `Task ${host.added} <b onclick="window.__injected=1">x</b>`, done: n % 3 === 0, waiting: n % 2 === 0, priority: [1, 2, 3, null][n % 4], dueDate: ['2020-01-01', null, '2999-12-31'][n % 3], completionDate: null } as never);
    } else if (m === 1 && t) t.done = !t.done;
    else if (m === 2 && t) host.tasks.splice(host.tasks.indexOf(t), 1);
    else if (t) t.line += 50;
    host.send('update', { tasks: host.tasks });
    await new Promise((resolve) => setTimeout(resolve, 30));
});
/** Use the switches, and filter by text some page names hold: random text matches none. */
const filter = registerCustomAction('filter', async (document: Document, window: Window, n: number) => {
    if (n < 2) { document.getElementById(['chk-todo-only', 'chk-waiting-only'][n]!)!.click(); return; }
    const input = document.getElementById('page-filter') as HTMLInputElement;
    input.value = ['', '', 'GARDEN', 'a', '日', ''][n]!;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
});
const outside = actions(() => [externalChange(0, 0), externalChange(1, 0), externalChange(2, 0), externalChange(3, 0), externalChange(1, 1), externalChange(0, 2), externalChange(2, 3), filter(0), filter(1), filter(2), filter(3), filter(4), filter(5)]);

export const explore = weighted([[10, clicks], [1, inputs], [6, outside], [1, keys], [1, waitOnce]]);
