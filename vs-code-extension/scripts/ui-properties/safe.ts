/**
 * Rules for the safe editor (`npm run verify:ui -- safe`), on the provider's own page with a fake
 * host that holds a draft as SafeEditorPanel does. Saves take a while, so typing, renaming and
 * restoring happen while one runs.
 *
 * Once the host has answered, every field shows the host's draft (a field being edited may be
 * ahead of it), Save is enabled exactly when the host has unsaved changes or a save is running,
 * and the password shows only when asked for.
 */
import { always, eventually, now, weighted } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { clicks, inputs, waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';
import { keys } from './shared.ts';

export * from './shared.ts';

type View = { title: string; username: string; password: string; url: string; notes: string; customFields: Record<string, string>; tags: string[]; attachmentNames: string[]; icon: number; groupUuid: string; expires: boolean; authenticatorKey: string; totp: unknown; history: unknown[] };
type Host = { view(): View; dirty: boolean };

const formMatchesHost = extract((state) => {
    const doc = state.document;
    const host = (state.window as unknown as { __host?: Host }).__host;
    if (!host || !doc.querySelector('.editor')) return true;
    const v = host.view();
    const active = doc.activeElement;
    const value = (sel: string, expected: string) => {
        const el = doc.querySelector<HTMLInputElement>(sel);
        return el !== null && (el === active || el.value === expected.replace(/\r\n?/g, '\n'));
    };
    const customs = [...doc.querySelectorAll<HTMLElement>('[data-custom]')].map((c) => c.dataset.custom!);
    const line = (s: string) => s.replace(/[\r\n]/g, '');
    return value('[data-field="title"]', line(v.title)) && value('[data-field="username"]', line(v.username)) && value('[data-field="password"]', line(v.password))
        && value('[data-field="url"]', line(v.url)) && value('[data-field="notes"]', v.notes)
        && JSON.stringify([...customs].sort()) === JSON.stringify(Object.keys(v.customFields).sort())
        && [...doc.querySelectorAll<HTMLInputElement>('[data-custom-input]')].every((el) => el === active || el.value === line(v.customFields[el.dataset.customInput!] ?? ''))
        && [...doc.querySelectorAll<HTMLInputElement>('[data-rename-custom]')].every((el) => el === active || el.value === el.dataset.renameCustom)
        && JSON.stringify([...doc.querySelectorAll<HTMLElement>('[data-attachment]')].map((a) => a.dataset.attachment)) === JSON.stringify(v.attachmentNames)
        && doc.querySelector<HTMLElement>('.icon-opt.selected')?.dataset.icon === String(v.icon)
        && doc.querySelectorAll('.history-row').length === v.history.length
        && (doc.getElementById('totp-code') !== null) === (v.totp !== null)
        && ((doc.activeElement?.id === 'group-select') || (doc.getElementById('group-select') as HTMLSelectElement).value === v.groupUuid)
        && (doc.getElementById('expires-check') as HTMLInputElement).checked === v.expires;
});
export const formFollowsHost = always(now(() => !formMatchesHost.current).implies(eventually(() => formMatchesHost.current).within(600, 'milliseconds')));

const saveIsRight = extract((state) => {
    const host = (state.window as unknown as { __host?: Host }).__host;
    const save = state.document.getElementById('save') as HTMLButtonElement | null;
    if (!host || !save) return true;
    return save.disabled === !host.dirty;
});
export const saveFollowsChanges = always(now(() => !saveIsRight.current).implies(eventually(() => saveIsRight.current).within(600, 'milliseconds')));

const passwordHidden = extract((state) => {
    const input = state.document.getElementById('password-input') as HTMLInputElement | null;
    const title = state.document.getElementById('toggle-password')?.title;
    return !input || (input.type === 'password') === (title === 'Show password');
});
export const passwordShownOnlyWhenAsked = always(() => passwordHidden.current);

/** What was typed last into each field is what the host holds, whatever was saved meanwhile. */
const typedKept = extract((state) => {
    const w = state.window as unknown as { __host?: Host; __sent?: { type: string; field?: string; value?: string }[] };
    if (!w.__host || !w.__sent) return true;
    const sent = w.__sent.slice(w.__sent.map((m) => m.type).lastIndexOf('restoreHistory') + 1);
    const view = w.__host.view() as unknown as Record<string, string>;
    return ['title', 'username', 'password', 'url', 'notes'].every((f) => {
        const last = sent.filter((m) => m.type === 'updateField' && m.field === f).at(-1);
        return !last || view[f] === last.value;
    });
});
export const typedTextIsKept = always(now(() => !typedKept.current).implies(eventually(() => typedKept.current).within(200, 'milliseconds')));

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
const own = actions(() => [rename(0, 0), rename(1, 1), rename(0, 2), rename(1, 3), rename(2, 4), rename(0, 5), saveAndType(1), saveAndType(2), setKey(0), setKey(1)]);

export const explore = weighted([[10, clicks], [6, inputs], [4, own], [1, keys], [1, waitOnce]]);
