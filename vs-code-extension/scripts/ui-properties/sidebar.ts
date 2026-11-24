/**
 * Rules for the small views: the kanban sidebar, the locked-safe view and the backlinks panel
 * (`npm run verify:ui -- kanban-sidebar`, `safe-locked`, `backlinks`), each on its provider's own
 * page with a fake host.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type Board = { slug: string; name: string };
type Host = { boards?: Board[]; current?: string; state?: { pro: boolean; safePath: string | null; keyFilePath: string | null } };

const viewMatchesHost = extract((state) => {
    const doc = state.document;
    const host = (state.window as unknown as { __host?: Host }).__host;
    if (!host || !doc.getElementById('app')?.firstElementChild) return true;
    if (host.boards) {
        const board = host.boards.find((b) => b.slug === host.current);
        const options = [...doc.querySelectorAll<HTMLElement>('.board-ac-option')].map((o) => o.dataset.slug!);
        return (doc.querySelector('.board-name')?.textContent ?? '') === (board ? board.name : '')
            && options.every((o) => o !== host.current && host.boards!.some((b) => b.slug === o));
    }
    if (host.state) {
        const s = host.state;
        const names = [...doc.querySelectorAll('.row-name')].map((n) => n.textContent);
        const last = (p: string | null) => (p ? p.split(/[/\\]/).at(-1)! : 'None');
        const expected = s.pro && s.safePath ? [last(s.safePath), last(s.keyFilePath)] : [];
        return JSON.stringify(names) === JSON.stringify(expected);
    }
    return true;
});
export const viewFollowsHost = always(now(() => !viewMatchesHost.current).implies(eventually(() => viewMatchesHost.current).within(300, 'milliseconds')));

/** The backlinks panel: every place it opens is a file and a line of the sample notes. */
const navigations = extract((state) => ((state.window as unknown as { __sent?: { command?: string; pagePath?: string; line?: number }[] }).__sent ?? [])
    .every((m) => m.command !== 'navigate' || (typeof m.pagePath === 'string' && m.pagePath.endsWith('.md') && Number.isInteger(m.line) && m.line! >= 0)));
export const opensFilesAndLines = always(() => navigations.current);

const oneFoldOneChevron = extract((state) => [...state.document.querySelectorAll('.chain-group')].every((g) =>
    g.querySelector('.chain-group-body')!.classList.contains('collapsed') === g.querySelector('.group-chevron')!.classList.contains('codicon-chevron-right')));
export const chevronShowsFold = always(() => oneFoldOneChevron.current);

const hostChange = registerCustomAction('hostChange', async (_document: Document, window: Window, n: number) => {
    const host = (window as unknown as { __host: Host & { send?(): void } }).__host;
    if (host.boards && host.boards.length < 12) host.boards.push({ slug: `extra-${host.boards.length}-${n}`, name: `Extra <img src=x onerror="window.__injected=1"> ${n}` });
    host.send?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
});
/** Click one of the backlinks panel's places, groups and switches, which are not buttons. */
const press = registerCustomAction('press', async (document: Document, _window: Window, n: number) => {
    const places = document.querySelectorAll<HTMLElement>('[data-navigate], [data-toggle-group], [data-action], .board-ac-option');
    places[n % Math.max(1, places.length)]?.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
});
const own = actions(() => [hostChange(1), hostChange(2), ...[0, 1, 2, 3, 5, 8, 13, 21, 34].map((n) => press(n))]);

export const explore = weighted([[10, clicks], [4, inputs], [6, own], [1, keys], [1, waitOnce]]);
