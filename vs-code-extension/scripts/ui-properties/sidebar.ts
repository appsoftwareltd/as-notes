/**
 * Rules for the small views: the kanban sidebar, the locked-safe view and the backlinks panel
 * (`npm run verify:ui -- kanban-sidebar`, `safe-locked`, `backlinks`), each on its provider's own
 * page with a fake host. A rule says which view it is for, and holds on the others because
 * what it looks at is not there.
 *
 * Kanban sidebar: the board named is the host's; the list under the switcher holds exactly the
 * other boards that match what is typed; and what is typed, the focus and the caret survive the
 * view being drawn again. Locked safe: the names and folders shown are the host's two paths and
 * nothing else, and every button pressed sends its own action, once. Backlinks: every place
 * shown is a sample note and a line of it (its first, or one that holds a link), a click opens
 * the file and line of the place clicked, and a group's chevron shows whether it is folded.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type Board = { slug: string; name: string };
type Place = { pagePath?: string; line?: number };
type Host = { boards?: Board[]; current?: string; state?: { pro: boolean; safePath: string | null; keyFilePath: string | null }; send?(): void };
type Harness = { __host?: Host; __sent?: ({ type?: string; command?: string } & Place)[]; __pressed?: string[]; __clicked?: Place[]; __notes?: Record<string, string>; __lost?: number; __wrongList?: number };

const viewMatchesHost = extract((state) => {
    const doc = state.document;
    const host = (state.window as unknown as Harness).__host;
    if (!host || !doc.getElementById('app')?.firstElementChild) return true;
    if (host.boards) {
        const board = host.boards.find((b) => b.slug === host.current);
        return (doc.querySelector('.board-name')?.textContent ?? '') === (board ? board.name : '');
    }
    if (host.state) {
        // The locked view is given two paths and shows each as a name and a folder: nothing else of the safe
        const s = host.state;
        const text = (selector: string) => [...doc.querySelectorAll(selector)].map((n) => n.textContent);
        const at = (p: string) => Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
        const name = (p: string | null) => (p ? p.slice(at(p) + 1) : 'None');
        const folder = (p: string | null) => (p ? (at(p) < 0 ? '' : p.slice(0, at(p)) || '/') : 'Unlocks with the master password alone.');
        const shown = s.pro && s.safePath !== null;
        return JSON.stringify(text('.row-name')) === JSON.stringify(shown ? [name(s.safePath), name(s.keyFilePath)] : [])
            && JSON.stringify(text('.row-path')) === JSON.stringify(shown ? [folder(s.safePath), folder(s.keyFilePath)] : []);
    }
    return true;
});
export const viewFollowsHost = always(now(() => !viewMatchesHost.current).implies(eventually(() => viewMatchesHost.current).within(300, 'milliseconds')));

/** The kanban sidebar: an open list holds exactly the other boards whose name or slug holds what is typed, in the host's order. */
const listMatchesTyping = extract((state) => {
    const doc = state.document;
    const host = (state.window as unknown as Harness).__host;
    const list = doc.getElementById('board-ac-dropdown');
    if (!host?.boards || !list || list.hasAttribute('hidden')) return true;
    const typed = ((doc.getElementById('board-switcher-input') as HTMLInputElement | null)?.value ?? '').toLowerCase();
    const expected = host.boards.filter((b) => b.slug !== host.current && (b.name.toLowerCase().includes(typed) || b.slug.toLowerCase().includes(typed))).map((b) => b.slug);
    return expected.length > 0 && JSON.stringify([...list.querySelectorAll<HTMLElement>('.board-ac-option')].map((o) => o.dataset.slug)) === JSON.stringify(expected);
});
export const switcherOffersMatchingBoards = always(now(() => !listMatchesTyping.current).implies(eventually(() => listMatchesTyping.current).within(300, 'milliseconds')));

/** The kanban sidebar: typing a part of a board's name opens the list with that board (counted by the typeInSwitcher action). */
const wrongList = extract((state) => (state.window as unknown as Harness).__wrongList ?? 0);
export const typingOpensTheList = always(() => wrongList.current === 0);

/** The kanban sidebar: what is typed, the focus and the caret survive the view being drawn again (counted by the typeDuringRedraw action). */
const lostToRedraw = extract((state) => (state.window as unknown as Harness).__lost ?? 0);
export const typingSurvivesRedraw = always(() => lostToRedraw.current === 0);

/** The locked safe view: every button pressed sends its own action, once, and nothing else is sent. */
const pressedWasSent = extract((state) => {
    const w = state.window as unknown as Harness;
    if (!w.__host?.state || !w.__sent || !w.__pressed) return true;
    return JSON.stringify(w.__sent.map((m) => m.type)) === JSON.stringify(w.__pressed);
});
export const eachButtonSendsItsAction = always(() => pressedWasSent.current);

/**
 * The backlinks panel: every place shown is a sample note and a line of it, which is the note's
 * first line (the note itself) or a line that holds a link, and some place is shown.
 */
const placesAreLinks = extract((state) => {
    const notes = (state.window as unknown as Harness).__notes;
    if (!notes || !state.document.querySelector('h1, h2, h3')) return true;
    const places = [...state.document.querySelectorAll<HTMLElement>('[data-navigate]')];
    return places.length > 0 && places.every((place) => {
        const lines = notes[place.dataset.navigate ?? '']?.split('\n');
        const line = Number(place.dataset.line);
        return lines !== undefined && Number.isInteger(line) && lines[line] !== undefined && (line === 0 || /\[\[.+\]\]/.test(lines[line]!));
    });
});
export const placesShownAreLinks = always(() => placesAreLinks.current);

/** The backlinks panel: each click on a place opens that place's file and line, and nothing else is opened. */
const clickedWasOpened = extract((state) => {
    const w = state.window as unknown as Harness;
    if (!w.__notes || !w.__sent || !w.__clicked) return true;
    const opened = w.__sent.filter((m) => m.command === 'navigate').map((m) => ({ pagePath: m.pagePath, line: m.line }));
    return JSON.stringify(opened) === JSON.stringify(w.__clicked);
});
export const opensThePlaceClicked = always(() => clickedWasOpened.current);

const oneFoldOneChevron = extract((state) => [...state.document.querySelectorAll('.chain-group')].every((g) =>
    g.querySelector('.chain-group-body')!.classList.contains('collapsed') === g.querySelector('.group-chevron')!.classList.contains('codicon-chevron-right')));
export const chevronShowsFold = always(() => oneFoldOneChevron.current);

const hostChange = registerCustomAction('hostChange', async (_document: Document, window: Window, n: number) => {
    const host = (window as unknown as Harness).__host!;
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
/** Type a part of another board's name into the switcher. Counts in window.__wrongList each time the list does not then hold the boards that match. */
const typeInSwitcher = registerCustomAction('typeInSwitcher', async (document: Document, window: Window, n: number) => {
    const w = window as unknown as Harness;
    const input = document.getElementById('board-switcher-input') as HTMLInputElement | null;
    const others = (w.__host?.boards ?? []).filter((b) => b.slug !== w.__host!.current);
    if (!input || others.length === 0) return;
    const typed = others[n % others.length]!.name.slice(0, 2 + (n % 3)).toLowerCase();
    input.focus();
    input.value = typed;
    input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const expected = others.filter((b) => b.name.toLowerCase().includes(typed) || b.slug.toLowerCase().includes(typed)).map((b) => b.slug);
    const list = document.getElementById('board-ac-dropdown');
    const shown = list && !list.hasAttribute('hidden') ? [...list.querySelectorAll<HTMLElement>('.board-ac-option')].map((o) => o.dataset.slug) : [];
    if (JSON.stringify(shown) !== JSON.stringify(expected)) w.__wrongList = (w.__wrongList ?? 0) + 1;
});
/** Type into the switcher while the host sends the view again. Counts in window.__lost each time the text, the focus or the caret is not as it was left. */
const typeDuringRedraw = registerCustomAction('typeDuringRedraw', async (document: Document, window: Window, n: number) => {
    const w = window as unknown as Harness;
    const input = document.getElementById('board-switcher-input') as HTMLInputElement | null;
    if (!input || !w.__host?.send) return;
    const typed = ['re', 'home', 'zz', 'a'][n % 4]!;
    input.focus();
    input.value = typed;
    input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    input.setSelectionRange(1, 1);
    w.__host.send();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const still = document.getElementById('board-switcher-input') as HTMLInputElement | null;
    if (!still || still.value !== typed || document.activeElement !== still || still.selectionStart !== 1) w.__lost = (w.__lost ?? 0) + 1;
});
const own = actions(() => [hostChange(1), hostChange(2), ...[0, 1, 2, 3, 5, 8, 13, 21, 34].map((n) => press(n)), typeInSwitcher(0), typeInSwitcher(1), typeInSwitcher(2), typeDuringRedraw(0), typeDuringRedraw(1), typeDuringRedraw(2)]);

export const explore = weighted([[10, clicks], [4, inputs], [6, own], [1, keys], [1, waitOnce]]);
