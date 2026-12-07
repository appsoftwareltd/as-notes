/**
 * Rules for the kanban webview, checked by Bombadil (`npm run verify:ui -- kanban`) on the
 * page KanbanEditorPanel itself builds (/test-webview/provider/kanban.html), whose fake host
 * answers as the panel does. Bombadil clicks, types into the card dialog, presses keys, and
 * drags cards and lanes: onto a lane, onto the upper and lower half of a card, onto themselves.
 *
 * The rules: those every view shares (shared.ts: no uncaught exception or unhandled rejection,
 * no program leftovers in the text, sample markup stays text, no CSP violation); one question
 * at a time; a card is archived or deleted only from its question; once the host has answered,
 * each lane shows exactly the host's cards for it, in their sort order; a card dropped where it
 * is sends nothing; a card edit carries only the fields the person touched; and what is typed
 * in the dialog, the focus and the caret survive the board being drawn again.
 *
 * A Bombadil specification exports only rules and action generators, and runs in Bombadil's
 * own runtime, so it imports nothing from the extension.
 */
import { always, eventually, next, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type HostCard = { id: string; lane: string; sortOrder?: number; created: string };
type Host = { state: { boardSlug: string; cards: HostCard[]; config: { lanes: string[] } }; externalChange(): void };
type Harness = { __host?: Host; __sent?: { type: string }[]; __untouchedSent?: string[]; __moved?: number; __lost?: number; __misplaced?: number };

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

const removals = extract((state) => ((state.window as unknown as Harness).__sent ?? []).filter((m) => m.type === 'deleteCard' || m.type === 'archiveCard').length);

/** A card is archived or deleted only from its question. */
export const removingAsksFirst = always(
    now(() => {
        const sent = removals.current;
        const asked = dialogs.current.archive;
        return next(() => asked || removals.current <= sent);
    }),
);

/** Whether each lane shows the host's cards for it, in the order the panel sends them: by sort order, then as created. */
const boardMatchesHost = extract((state) => {
    const host = (state.window as unknown as Harness).__host;
    if (!host || !host.state.boardSlug) return true;
    const order = (c: HostCard) => c.sortOrder ?? Date.parse(c.created);
    const expected = host.state.config.lanes.map((lane) => host.state.cards.filter((c) => c.lane === lane).sort((a, b) => order(a) - order(b)).map((c) => c.id));
    const shown = [...state.document.querySelectorAll<HTMLElement>('.lane-cards[data-lane-id]')].map((lane) => [...lane.querySelectorAll<HTMLElement>('.card[data-card-id]')].map((c) => c.dataset.cardId));
    // Two cards with one sort order may be shown either way round
    const ties = new Set(host.state.cards.map((c) => `${c.lane} ${order(c)}`)).size !== host.state.cards.length;
    return ties ? JSON.stringify(expected.map((l) => [...l].sort())) === JSON.stringify(shown.map((l) => [...l].sort())) : JSON.stringify(expected) === JSON.stringify(shown);
});

/** A board that differs from the host's state catches up within a second. */
export const boardFollowsHost = always(now(() => !boardMatchesHost.current).implies(eventually(() => boardMatchesHost.current).within(1, 'seconds')));

/** A card dropped where it already is moves nothing: no message, so no file is written. */
const movedInPlace = extract((state) => (state.window as unknown as Harness).__moved ?? 0);
export const dropInPlaceSendsNothing = always(() => movedInPlace.current === 0);

/** A card dropped on the upper half of another is then right above it, and on the lower half right below it. */
const misplaced = extract((state) => (state.window as unknown as Harness).__misplaced ?? 0);
export const dropLandsWhereItWasDropped = always(() => misplaced.current === 0);

/** A card edit carries only the fields the person touched in the dialog: the rest may have changed elsewhere. */
const untouchedSent = extract((state) => ((state.window as unknown as Harness).__untouchedSent ?? []).length);
export const editSendsOnlyWhatWasTouched = always(() => untouchedSent.current === 0);

/** What is typed in the dialog, the focus and the caret are still there after the board is drawn again. */
const lostToRedraw = extract((state) => (state.window as unknown as Harness).__lost ?? 0);
export const typingSurvivesRedraw = always(() => lostToRedraw.current === 0);

// ---- Actions ----------------------------------------------------------------------------------

/** The events a browser sends for a drag, with the pointer at `y` of the way down the target. */
function dragAndDrop(window: Window, source: Element, target: Element, y: number): void {
    const rect = target.getBoundingClientRect();
    const data = new (window as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer();
    const DragEvent = (window as unknown as { DragEvent: typeof globalThis.DragEvent }).DragEvent;
    const fire = (el: Element, type: string) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height * y }));
    fire(source, 'dragstart');
    fire(target, 'dragover');
    fire(target, 'drop');
    fire(source, 'dragend');
}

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
    dragAndDrop(window, source, target, 0.9);
    await new Promise((resolve) => setTimeout(resolve, 50));
});

/**
 * Drop a card on the upper or the lower half of another card: above it or below it. Counts in
 * window.__misplaced each time the card is not then where it was dropped, which must stay 0.
 */
const dropOnCard = registerCustomAction('dropOnCard', async (document: Document, window: Window, n: number, m: number) => {
    const w = window as unknown as Harness;
    const cards = [...document.querySelectorAll<HTMLElement>('.card[data-card-id]')];
    const source = cards[n % Math.max(1, cards.length)];
    const target = cards[m % Math.max(1, cards.length)];
    if (!source || !target || source === target) return;
    const above = (n + m) % 2 === 0;
    const [sourceId, targetId] = [source.dataset.cardId!, target.dataset.cardId!];
    dragAndDrop(window, source, target, above ? 0.1 : 0.9);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const lane = document.querySelector(`.card[data-card-id="${targetId}"]`)?.closest('.lane-cards');
    const order = lane ? [...lane.querySelectorAll<HTMLElement>('.card[data-card-id]')].map((c) => c.dataset.cardId) : [];
    const at = order.indexOf(targetId);
    if (at === -1 || order[above ? at - 1 : at + 1] !== sourceId) w.__misplaced = (w.__misplaced ?? 0) + 1;
});

/**
 * Drop a card where it already is: on itself, or on the card next to it on the side it is
 * already on. Counts the moves the webview sent for it in window.__moved, which must stay 0.
 */
const dropInPlace = registerCustomAction('dropInPlace', async (document: Document, window: Window, n: number, m: number) => {
    const w = window as unknown as Harness;
    const cards = [...document.querySelectorAll<HTMLElement>('.card[data-card-id]')];
    const source = cards[n % Math.max(1, cards.length)];
    if (!source || !w.__sent) return;
    const before = w.__sent.filter((s) => s.type === 'moveCard').length;
    const below = source.nextElementSibling as HTMLElement | null;
    const above = source.previousElementSibling as HTMLElement | null;
    if (m === 0) dragAndDrop(window, source, source, 0.2);
    else if (m === 1) dragAndDrop(window, source, source, 0.8);
    else if (m === 2 && below?.matches('.card')) dragAndDrop(window, source, below, 0.1);
    else if (m === 3 && above?.matches('.card')) dragAndDrop(window, source, above, 0.9);
    await new Promise((resolve) => setTimeout(resolve, 30));
    w.__moved = (w.__moved ?? 0) + w.__sent.filter((s) => s.type === 'moveCard').length - before;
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
    const rect = target.getBoundingClientRect();
    const data = new (window as unknown as { DataTransfer: typeof DataTransfer }).DataTransfer();
    const DragEvent = (window as unknown as { DragEvent: typeof globalThis.DragEvent }).DragEvent;
    const fire = (el: Element, type: string) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.left + 10, clientY: rect.bottom - 4 }));
    fire(source, 'dragstart');
    (window as unknown as Harness).__host!.externalChange();
    await new Promise((resolve) => setTimeout(resolve, 30));
    fire(target, 'dragover');
    fire(target, 'drop');
    fire(source, 'dragend');
    await new Promise((resolve) => setTimeout(resolve, 50));
});

/**
 * Type in the card dialog while a card changes elsewhere and the host sends the board again.
 * Opens a card first when no dialog is open. Counts in window.__lost each time the text, the
 * focus or the caret is not as it was left, which must stay 0.
 */
const typeDuringRedraw = registerCustomAction('typeDuringRedraw', async (document: Document, window: Window, n: number, m: number) => {
    const w = window as unknown as Harness;
    const backdrop = document.getElementById('modal-backdrop');
    if (!backdrop || !w.__host) return;
    if (backdrop.hasAttribute('hidden')) {
        // A question that is open covers the board: a person cannot reach a card under it
        if (!document.getElementById('confirm-backdrop')?.hasAttribute('hidden')) return;
        const cards = document.querySelectorAll<HTMLElement>('.card[data-card-id] .card-footer');
        cards[n % Math.max(1, cards.length)]?.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (backdrop.hasAttribute('hidden')) return;
    }
    const fields = ['modal-description', 'modal-assignee', 'modal-duedate', 'modal-label-input', 'modal-title-input'].map((id) => document.getElementById(id) as HTMLInputElement | null).filter((el): el is HTMLInputElement => !!el && el.getClientRects().length > 0);
    const input = fields[m % Math.max(1, fields.length)];
    if (!input) return;
    input.focus();
    const typed = `${input.value.slice(0, 20)}t${n}`;
    input.value = typed;
    input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    const caret = Math.min(2, typed.length);
    input.setSelectionRange(caret, caret);
    w.__host.externalChange();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const still = document.getElementById(input.id) as HTMLInputElement | null;
    const kept = still !== null && still.value === typed && document.activeElement === still && still.selectionStart === caret;
    if (!kept) w.__lost = (w.__lost ?? 0) + 1;
});

const dragging = actions(() => [
    drag(0, 1), drag(1, 2), drag(2, 0), drag(3, 3), drag(4, 1), drag(5, 2), slowDrag(0, 2), slowDrag(2, 1),
    dropOnCard(0, 1), dropOnCard(1, 0), dropOnCard(2, 0), dropOnCard(3, 1), dropOnCard(1, 4), dropOnCard(5, 2),
    dropInPlace(0, 0), dropInPlace(1, 1), dropInPlace(0, 2), dropInPlace(1, 3), dropInPlace(2, 0), dropInPlace(3, 2),
]);
const typing = actions(() => [typeDuringRedraw(0, 0), typeDuringRedraw(1, 1), typeDuringRedraw(2, 2), typeDuringRedraw(3, 3), typeDuringRedraw(4, 4), typeDuringRedraw(2, 0)]);

export const explore = weighted([
    [10, clicks],
    [6, inputs],
    [5, dragging],
    [3, typing],
    [3, keys],
    [1, waitOnce],
]);
