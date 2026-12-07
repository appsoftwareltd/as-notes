/**
 * Rules for the kanban webview, checked by Bombadil (`npm run verify:ui -- kanban`) on the
 * page KanbanEditorPanel itself builds (/test-webview/provider/kanban.html), whose fake host answers as KanbanEditorPanel
 * does. Bombadil clicks, types into the card dialog, presses keys, and drags cards and lanes.
 *
 * The rules: no uncaught exception or unhandled rejection; one question at a time; a card is
 * archived or deleted only from its question; no
 * text reads "undefined", "NaN", "Invalid Date" or "[object Object]"; and once the host has
 * answered, the board shows exactly the host's cards, each in its own lane.
 *
 * A Bombadil specification exports only rules and action generators, and runs in Bombadil's
 * own runtime, so it imports nothing from the extension.
 */
import { always, eventually, next, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';

export { noUncaughtExceptions, noUnhandledPromiseRejections } from '@antithesishq/bombadil/browser/defaults/properties';

type HostCard = { id: string; lane: string };
type Host = { state: { boardSlug: string; cards: HostCard[]; config: { lanes: string[] } } };

const leftovers = extract((state) => /\bundefined\b|\[object Object\]|\bNaN\b|Invalid Date/.test(state.document.body?.innerText ?? ''));
export const noProgramLeftoversShown = always(() => !leftovers.current);

/** Which dialogs are open: the card dialog, its "discard changes?" question, the archive-or-delete question. */
const dialogs = extract((state) => {
    const open = (id: string) => {
        const el = state.document.getElementById(id);
        return !!el && !el.hasAttribute('hidden') && el.getClientRects().length > 0;
    };
    return { card: open('modal-backdrop'), discard: open('modal-discard-backdrop'), archive: open('confirm-backdrop') };
});

/**
 * One question at a time: the "discard changes?" question only over the card dialog, and the
 * archive-or-delete question never with the card dialog.
 */
export const oneDialogAtATime = always(() => {
    const d = dialogs.current;
    return (!d.discard || d.card) && !(d.archive && (d.card || d.discard));
});

const removals = extract((state) => ((state.window as unknown as { __sent?: { type: string }[] }).__sent ?? []).filter((m) => m.type === 'deleteCard' || m.type === 'archiveCard').length);

/** A card is archived or deleted only from its question. */
export const removingAsksFirst = always(
    now(() => {
        const sent = removals.current;
        const asked = dialogs.current.archive;
        return next(() => asked || removals.current <= sent);
    }),
);

/** Whether the board shows the host's cards, each in the lane the host has it in. */
const boardMatchesHost = extract((state) => {
    const host = (state.window as unknown as { __host?: Host }).__host;
    if (!host || !host.state.boardSlug) return true;
    const shownLanes = new Set(host.state.config.lanes);
    const expected = host.state.cards.filter((c) => shownLanes.has(c.lane)).map((c) => `${c.id}@${c.lane}`).sort();
    const shown = [...state.document.querySelectorAll('.lane-cards[data-lane-id] .card[data-card-id]')]
        .map((el) => `${(el as HTMLElement).dataset.cardId}@${(el.closest('.lane-cards') as HTMLElement).dataset.laneId}`)
        .sort();
    return JSON.stringify(expected) === JSON.stringify(shown);
});

/** A board that differs from the host's state catches up within a second. */
export const boardFollowsHost = always(now(() => !boardMatchesHost.current).implies(eventually(() => boardMatchesHost.current).within(1, 'seconds')));

// ---- Actions ----------------------------------------------------------------------------------

/**
 * Drag a card (or, every third time, a lane header) onto a lane, with the events a browser
 * sends for a drag: dragstart, dragover, drop and dragend.
 */
const drag = registerCustomAction('drag', async (document: Document, window: Window, n: number, m: number) => {
    const lanes = [...document.querySelectorAll<HTMLElement>('.lane-cards[data-lane-id]')];
    const sources = n % 3 === 0 ? [...document.querySelectorAll<HTMLElement>('[data-drag-lane-id]')] : [...document.querySelectorAll<HTMLElement>('.card[data-card-id]')];
    const source = sources[n % Math.max(1, sources.length)];
    const target = lanes[m % Math.max(1, lanes.length)];
    if (!source || !target) return;
    const data = new window.DataTransfer();
    const fire = (el: Element, type: string) => el.dispatchEvent(new window.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    fire(source, 'dragstart');
    fire(target, 'dragover');
    fire(target, 'drop');
    fire(source, 'dragend');
    await new Promise((resolve) => setTimeout(resolve, 50));
});

/**
 * A slow drag: while the card is held, a card file changes outside the webview and the host
 * sends the new board. The webview must show it once the drag ends.
 */
const slowDrag = registerCustomAction('slowDrag', async (document: Document, window: Window, n: number, m: number) => {
    const lanes = [...document.querySelectorAll<HTMLElement>('.lane-cards[data-lane-id]')];
    const cards = [...document.querySelectorAll<HTMLElement>('.card[data-card-id]')];
    const source = cards[n % Math.max(1, cards.length)];
    const target = lanes[m % Math.max(1, lanes.length)];
    if (!source || !target) return;
    const data = new window.DataTransfer();
    const fire = (el: Element, type: string) => el.dispatchEvent(new window.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    fire(source, 'dragstart');
    (window as unknown as { __host: { externalChange(): void } }).__host.externalChange();
    await new Promise((resolve) => setTimeout(resolve, 30));
    fire(target, 'dragover');
    fire(target, 'drop');
    fire(source, 'dragend');
    await new Promise((resolve) => setTimeout(resolve, 50));
});

const dragging = actions(() => [drag(0, 1), drag(1, 2), drag(2, 0), drag(3, 3), drag(4, 1), drag(5, 2), slowDrag(0, 2), slowDrag(2, 1)]);
const keys = actions(() => [{ PressKey: { code: 27 } }, { PressKey: { code: 13 } }, { PressKey: { code: 9 } }]);

export const explore = weighted([
    [10, clicks],
    [6, inputs],
    [4, dragging],
    [3, keys],
    [1, waitOnce],
]);
