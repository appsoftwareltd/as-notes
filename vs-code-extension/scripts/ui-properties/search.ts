/**
 * Rules for the search view (`npm run verify:ui -- search`), on the page the view's own provider builds (/test-webview/provider/search.html), while
 * pages come and go.
 *
 * The list shows entries of the host that hold the typed text, at most 20 and none when it is
 * empty; at most one is highlighted; Go is enabled only for an entry that exists; and every page
 * the view asks to open is, or was, one of the host's.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type Entry = { label: string; detail: string; pagePath: string; pageFileName: string; kind: string };
type Host = { entries: Entry[]; ever?: string[] };

const listIsRight = extract((state) => {
    const doc = state.document;
    const host = (state.window as unknown as { __host?: Host }).__host;
    const input = doc.getElementById('search-input') as HTMLInputElement | null;
    if (!host || !input) return true;
    const query = input.value.trim().toLowerCase();
    const labels = [...doc.querySelectorAll('.dropdown-item .entry-label')].map((e) => e.textContent!);
    if (labels.length === 0) return true;
    const expected = query ? host.entries.map((e) => e.label).filter((l) => l.toLowerCase().includes(query)).slice(0, 20) : [];
    return JSON.stringify(labels) === JSON.stringify(expected);
});
export const listFollowsText = always(now(() => !listIsRight.current).implies(eventually(() => listIsRight.current).within(80, 'milliseconds')));

const highlights = extract((state) => state.document.querySelectorAll('.dropdown-item-active').length);
export const atMostOneHighlight = always(() => highlights.current <= 1);

const goIsRight = extract((state) => {
    const host = (state.window as unknown as { __host?: Host }).__host;
    const input = state.document.getElementById('search-input') as HTMLInputElement | null;
    const go = state.document.getElementById('goto-btn') as HTMLButtonElement | null;
    if (!host || !input || !go || go.disabled) return true;
    return host.entries.some((e) => e.label === input.value);
});
export const goOnlyToAnEntry = always(now(() => !goIsRight.current).implies(eventually(() => goIsRight.current).within(80, 'milliseconds')));

const opened = extract((state) => {
    const w = state.window as unknown as { __host?: Host; __sent?: { type: string; pagePath: string }[]; __start?: string[] };
    if (!w.__host) return true;
    const known = new Set([...(w.__host.ever ?? []), ...w.__host.entries.map((e) => e.pagePath)]);
    return (w.__sent ?? []).every((m) => m.type !== 'navigateTo' || known.has(m.pagePath));
});
export const opensOnlyKnownPages = always(() => opened.current);

const pagesChange = registerCustomAction('pagesChange', async (_document: Document, window: Window, n: number, m: number) => {
    const host = (window as unknown as { __host: Host & { send(type: string, payload: unknown): void; added?: number } }).__host;
    host.ever = [...new Set([...(host.ever ?? []), ...host.entries.map((e) => e.pagePath)])];
    if (m === 0 && host.entries.length < 60) {
        host.added = (host.added ?? 0) + 1;
        const label = [`Garden ${host.added}`, `a ${host.added} <img src=x onerror="window.__injected=1">`, `test "${host.added}" & more`][n % 3]!;
        host.entries.splice(n % (host.entries.length + 1), 0, { label, detail: label, pagePath: `${label}.md`, pageFileName: label, kind: 'page' });
    } else host.entries.splice(n % Math.max(1, host.entries.length), 1);
    host.send('update', { entries: host.entries });
    await new Promise((resolve) => setTimeout(resolve, 30));
});
/** Type text that some entries hold: random text matches nothing. */
const typeKnown = registerCustomAction('typeKnown', async (document: Document, window: Window, n: number) => {
    const input = document.getElementById('search-input') as HTMLInputElement;
    input.focus();
    input.value = ['garden', 'a', 'e', 'test', 'Seed', ' ', ''][n]!;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
});
const choose = registerCustomAction('choose', async (document: Document, window: Window, n: number) => {
    const items = document.querySelectorAll('.dropdown-item');
    items[n % Math.max(1, items.length)]?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
});
const own = actions(() => [pagesChange(0, 0), pagesChange(1, 0), pagesChange(2, 0), pagesChange(1, 1), typeKnown(0), typeKnown(1), typeKnown(2), typeKnown(3), typeKnown(4), typeKnown(5), typeKnown(6), choose(0), choose(2)]);

export const explore = weighted([[6, clicks], [1, inputs], [10, own], [2, keys], [1, waitOnce]]);
