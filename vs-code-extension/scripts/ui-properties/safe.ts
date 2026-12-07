/**
 * Rules for the safe editor (`npm run verify:ui -- safe`), on the provider's own page with a fake
 * host that holds a draft as SafeEditorPanel does. Saves take a while, so typing, renaming and
 * restoring happen while one runs.
 *
 * Once the host has answered, every field shows the host's draft (a field being edited may be
 * ahead of it), and Save is enabled exactly when the host has unsaved changes or a save is
 * running. What a person typed last into a field is what the field shows and what the host
 * holds, whatever was saved meanwhile. The password and the authenticator key show only when
 * they were asked for (the harness counts the presses of their buttons itself), and neither
 * is ever part of the page's text. The focus, the caret, and tags and a field's name that are
 * typed and not committed survive the form being drawn again.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type View = { title: string; username: string; password: string; url: string; notes: string; customFields: Record<string, string>; tags: string[]; attachmentNames: string[]; icon: number; groupUuid: string; expires: boolean; hasAuthenticatorKey: boolean; totp: unknown; history: unknown[] };
type Host = { view(): View; dirty: boolean; draft: { values: Record<string, string | undefined> }; send(): void };
type Harness = { __host?: Host; __typed?: Record<string, string>; __asked?: { password: boolean; key: boolean }; __lost?: number; __count?: number };

/** The first part of the form that differs from the host's draft, or '' when none does: a broken rule then says which. */
const formDiffersIn = extract((state): string => {
    const doc = state.document;
    const host = (state.window as unknown as { __host?: Host }).__host;
    if (!host || !doc.querySelector('.editor')) return '';
    const v = host.view();
    const active = doc.activeElement;
    const value = (sel: string, expected: string) => {
        const el = doc.querySelector<HTMLInputElement>(sel);
        return el !== null && (el === active || el.value === expected.replace(/\r\n?/g, '\n'));
    };
    const customs = [...doc.querySelectorAll<HTMLElement>('[data-custom]')].map((c) => c.dataset.custom!);
    const line = (s: string) => s.replace(/[\r\n]/g, '');
    const parts: [string, boolean][] = [
        ['title', value('[data-field="title"]', line(v.title))], ['username', value('[data-field="username"]', line(v.username))], ['password', value('[data-field="password"]', line(v.password))],
        ['url', value('[data-field="url"]', line(v.url))], ['notes', value('[data-field="notes"]', v.notes)],
        ['custom fields', JSON.stringify([...customs].sort()) === JSON.stringify(Object.keys(v.customFields).sort())],
        ['custom values', [...doc.querySelectorAll<HTMLInputElement>('[data-custom-input]')].every((el) => el === active || el.value === line(v.customFields[el.dataset.customInput!] ?? ''))],
        ['custom names', [...doc.querySelectorAll<HTMLInputElement>('[data-rename-custom]')].every((el) => el === active || el.value === el.dataset.renameCustom)],
        ['attachments', JSON.stringify([...doc.querySelectorAll<HTMLElement>('[data-attachment]')].map((a) => a.dataset.attachment)) === JSON.stringify(v.attachmentNames)],
        ['icon', doc.querySelector<HTMLElement>('.icon-opt.selected')?.dataset.icon === String(v.icon)],
        ['history', doc.querySelectorAll('.history-row').length === v.history.length],
        ['one-time code', (doc.getElementById('totp-code') !== null) === (v.totp !== null)],
        ['group', (doc.activeElement?.id === 'group-select') || (doc.getElementById('group-select') as HTMLSelectElement).value === v.groupUuid],
        ['expiry', (doc.getElementById('expires-check') as HTMLInputElement).checked === v.expires],
    ];
    return parts.find(([, same]) => !same)?.[0] ?? '';
});
export const formFollowsHost = always(now(() => formDiffersIn.current !== '').implies(eventually(() => formDiffersIn.current === '').within(600, 'milliseconds')));

const saveIsRight = extract((state) => {
    const host = (state.window as unknown as { __host?: Host }).__host;
    const save = state.document.getElementById('save') as HTMLButtonElement | null;
    if (!host || !save) return true;
    return save.disabled === !host.dirty;
});
export const saveFollowsChanges = always(now(() => !saveIsRight.current).implies(eventually(() => saveIsRight.current).within(600, 'milliseconds')));

/** The password is hidden until its button is pressed, and hidden again when it is pressed again. */
const passwordAsAsked = extract((state) => {
    const input = state.document.getElementById('password-input') as HTMLInputElement | null;
    const asked = (state.window as unknown as Harness).__asked;
    return !input || !asked || input.type === (asked.password ? 'text' : 'password');
});
export const passwordShownOnlyWhenAsked = always(() => passwordAsAsked.current);

/** The authenticator key is in its field only while it was asked for: until then the field is empty or holds what is being typed. */
const keyAsAsked = extract((state) => {
    const w = state.window as unknown as Harness;
    const input = state.document.getElementById('authkey-input') as HTMLInputElement | null;
    const key = w.__host?.draft.values.otp;
    return !input || !w.__asked || !key || w.__asked.key || input.value !== key;
});
export const keyShownOnlyWhenAsked = always(() => keyAsAsked.current);

/** Neither secret is ever part of the page's text: they are in fields, which can be hidden. */
const secretInText = extract((state) => {
    const values = (state.window as unknown as Harness).__host?.draft.values;
    const text = state.document.body?.innerText ?? '';
    return [values?.Password, values?.otp].some((secret) => secret !== undefined && secret.length >= 6 && text.includes(secret));
});
export const noSecretInTheText = always(() => !secretInText.current);

/**
 * What was typed last into each field (recorded from the input events, apart from the editor's
 * own code) is what the field shows and what the host holds, whatever was saved meanwhile.
 */
const typedKept = extract((state) => {
    const w = state.window as unknown as Harness;
    if (!w.__host || !w.__typed) return true;
    const view = w.__host.view() as unknown as Record<string, string>;
    return Object.entries(w.__typed).every(([field, typed]) => {
        const el = state.document.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
        return el !== null && el.value === typed && view[field] === typed;
    });
});
export const typedTextIsKept = always(now(() => !typedKept.current).implies(eventually(() => typedKept.current).within(200, 'milliseconds')));

/** The focus, the caret and text that is typed and not committed are still there after the form is drawn again. */
const lostToRedraw = extract((state) => (state.window as unknown as Harness).__lost ?? 0);
export const typingSurvivesRedraw = always(() => lostToRedraw.current === 0);

/** Rename a custom field: to a name that is free, taken, or awkward. */
const rename = registerCustomAction('rename', async (document: Document, window: Window, n: number, m: number) => {
    const fields = document.querySelectorAll<HTMLInputElement>('[data-rename-custom]');
    const field = fields[n % Math.max(1, fields.length)];
    if (!field) return;
    field.focus();
    field.value = ['Title', 'constructor', '__proto__', 'a "quoted" \\ name', '<img src=x onerror="window.__injected=1">', ''][m]!;
    field.dispatchEvent(new window.Event('change', { bubbles: true }));
    field.blur();
    await new Promise((resolve) => setTimeout(resolve, 20));
});
const saveAndType = registerCustomAction('saveAndType', async (document: Document, window: Window, n: number) => {
    const save = document.getElementById('save') as HTMLButtonElement;
    const notes = document.querySelector<HTMLTextAreaElement>('[data-field="notes"]')!;
    save.click();
    notes.focus();
    notes.value += String(n);
    notes.value = notes.value.slice(-60);
    notes.dispatchEvent(new window.Event('input', { bubbles: true }));
});
const setKey = registerCustomAction('setKey', async (document: Document, _window: Window, n: number) => {
    const input = document.getElementById('authkey-input') as HTMLInputElement;
    input.value = ['ABCDEFGH234', 'not a key!', ''][n]!;
    document.getElementById('set-totp')!.click();
});
/**
 * Put the caret in a field, or type tags or a field's name without committing them, while the
 * host sends the entry again. Counts in window.__lost each time the focus, the caret or the
 * text is not as it was left, which must stay 0.
 */
const typeDuringRedraw = registerCustomAction('typeDuringRedraw', async (document: Document, window: Window, n: number, m: number) => {
    const w = window as unknown as Harness;
    if (!w.__host || !document.querySelector('.editor')) return;
    const selector = ['[data-field="notes"]', '[data-field="title"]', '#tags-input', '[data-rename-custom]', '#authkey-input'][m]!;
    const input = [...document.querySelectorAll<HTMLInputElement>(selector)][n % Math.max(1, document.querySelectorAll(selector).length)];
    if (!input) return;
    input.focus();
    // Tags, a field's name and a key are with the host only once they are committed: type one and
    // leave it. Each is text that was never typed before: text that was committed earlier is the
    // host's, and a redraw may rightly show it as the host holds it (trimmed, say).
    const uncommitted = m >= 2;
    w.__count = (w.__count ?? 0) + 1;
    if (uncommitted) input.value = `${input.value.slice(0, 10)}u${w.__count}`;
    const typed = input.value;
    const caret = Math.min(1, typed.length);
    input.setSelectionRange(caret, caret);
    const name = input.getAttribute('data-rename-custom');
    w.__host.send();
    await new Promise((resolve) => setTimeout(resolve, 40));
    const still = name === null ? document.querySelector<HTMLInputElement>(selector) : [...document.querySelectorAll<HTMLInputElement>('[data-rename-custom]')].find((el) => el.getAttribute('data-rename-custom') === name);
    const kept = still !== undefined && still !== null && document.activeElement === still && still.selectionStart === caret && (!uncommitted || still.value === typed);
    if (!kept) w.__lost = (w.__lost ?? 0) + 1;
    // Leave the field, which commits what was typed
    still?.blur();
    await new Promise((resolve) => setTimeout(resolve, 20));
});
const own = actions(() => [rename(0, 0), rename(1, 1), rename(0, 2), rename(1, 3), rename(2, 4), rename(0, 5), saveAndType(1), saveAndType(2), setKey(0), setKey(1),
    typeDuringRedraw(0, 0), typeDuringRedraw(0, 1), typeDuringRedraw(1, 2), typeDuringRedraw(0, 3), typeDuringRedraw(1, 3), typeDuringRedraw(2, 4)]);

export const explore = weighted([[10, clicks], [6, inputs], [4, own], [1, keys], [1, waitOnce]]);
