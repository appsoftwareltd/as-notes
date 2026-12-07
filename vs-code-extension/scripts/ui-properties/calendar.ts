/**
 * Rules for the calendar view (`npm run verify:ui -- calendar`), on the page the view's own provider builds (/test-webview/provider/calendar.html),
 * while journal entries come and go.
 *
 * The grid holds every day of the month in its title once, in order, under the right weekday;
 * the marked days are exactly the host's journal days of that month; today is marked only in
 * its own month; and every day the view asks to open was a real date.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const gridIsRight = extract((state) => {
    const title = state.document.querySelector('.cal-title')?.textContent ?? '';
    const [name, year] = title.split(' ');
    const month = MONTHS.indexOf(name!);
    const days = [...state.document.querySelectorAll<HTMLElement>('.cal-day')].map((d) => d.dataset.date!);
    if (!title) return true;
    if (month < 0) return false;
    const first = new Date(Number(year), month, 1);
    const expected: string[] = [];
    for (const d = new Date(first); d.getMonth() === month; d.setDate(d.getDate() + 1)) expected.push(iso(d));
    const blanks = state.document.querySelectorAll('.cal-blank').length;
    const today = [...state.document.querySelectorAll<HTMLElement>('.cal-today')].map((d) => d.dataset.date!);
    const now = iso(new Date());
    return JSON.stringify(days) === JSON.stringify(expected) && blanks === (first.getDay() + 6) % 7
        && JSON.stringify(today) === JSON.stringify(expected.includes(now) ? [now] : []);
});
export const everyDayOnce = always(() => gridIsRight.current);

const marksMatch = extract((state) => {
    const host = (state.window as unknown as { __host?: { journalDates: string[] } }).__host;
    const days = [...state.document.querySelectorAll<HTMLElement>('.cal-day')];
    if (!host || days.length === 0) return true;
    const month = days[0]!.dataset.date!.slice(0, 7);
    const expected = [...new Set(host.journalDates)].filter((d) => d.startsWith(month)).sort();
    const marked = days.filter((d) => d.classList.contains('cal-has-journal')).map((d) => d.dataset.date!);
    return JSON.stringify(marked) === JSON.stringify(expected);
});
export const marksFollowJournal = always(now(() => !marksMatch.current).implies(eventually(() => marksMatch.current).within(300, 'milliseconds')));

const opened = extract((state) => ((state.window as unknown as { __sent?: { type: string; date: string }[] }).__sent ?? [])
    .every((m) => m.type !== 'openJournal' || (() => { const [y, mo, d] = m.date.split('-').map(Number); return iso(new Date(y!, mo! - 1, d)) === m.date; })()));
export const opensRealDays = always(() => opened.current);

const journalChange = registerCustomAction('journalChange', async (document: Document, window: Window, n: number, m: number) => {
    const host = (window as unknown as { __host: { journalDates: string[]; send(type: string, payload: unknown): void } }).__host;
    const days = [...document.querySelectorAll<HTMLElement>('.cal-day')].map((d) => d.dataset.date!);
    if (m === 0) host.journalDates.push(days[n % days.length]!); else host.journalDates.splice(0, n + 1);
    host.send('journalDates', { dates: host.journalDates });
    await new Promise((resolve) => setTimeout(resolve, 30));
});
const own = actions(() => [journalChange(0, 0), journalChange(13, 0), journalChange(30, 0), journalChange(1, 1)]);

export const explore = weighted([[10, clicks], [3, own], [1, keys], [1, waitOnce]]);
