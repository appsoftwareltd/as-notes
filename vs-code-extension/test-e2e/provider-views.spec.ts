/**
 * The password safe editor, the locked-safe view, the kanban sidebar and the backlinks panel, in
 * the HTML their own providers give VS Code, under the providers' own Content-Security-Policy.
 */
import { expect, test, type Page } from '@playwright/test';

type Sent = { type?: string; command?: string; [key: string]: unknown };
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent);
const injected = (page: Page) => page.evaluate(() => (window as unknown as { __injected?: number }).__injected ?? 0);

async function open(page: Page, path: string): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Firefox asks for a page icon, which VS Code never does, and the CSP refuses it
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('FaviconLoader')) errors.push(m.text()); });
    await page.goto(`/test-webview/provider/${path}`);
    return errors;
}

test.describe('safe editor', () => {
    const field = (page: Page, name: string) => page.locator(`[data-field="${name}"]`);

    test('shows every field as text, with the password hidden until asked for', async ({ page }) => {
        const errors = await open(page, 'safe.html');
        await expect(field(page, 'title')).toHaveValue('Mail <img src=x onerror="window.__injected=1">');
        await expect(page.locator('#password-input')).toHaveAttribute('type', 'password');
        await page.locator('#toggle-password').click();
        await expect(page.locator('#password-input')).toHaveAttribute('type', 'text');
        await expect(page.locator('[data-custom-input]')).toHaveCount(2);
        await expect(page.locator('[data-rename-custom]').nth(0)).toHaveValue('PIN "quoted"');
        await expect(page.locator('[data-custom-input]').nth(0)).toHaveValue('1234');
        expect(await injected(page)).toBe(0);
        expect(errors).toEqual([]);
    });

    test('marks a change as unsaved, saves it and says so', async ({ page }) => {
        await open(page, 'safe.html');
        await expect(page.locator('#save')).toBeDisabled();
        await field(page, 'username').fill('new.user');
        await expect(page.locator('#save-status')).toHaveText('Unsaved changes');
        await page.locator('#save').click();
        await expect(page.locator('#save-status')).toHaveText('Saved.');
        await expect(page.locator('#save')).toBeDisabled();
        await expect(field(page, 'username')).toHaveValue('new.user');
    });

    test('keeps what is typed while a save runs, and leaves it unsaved', async ({ page }) => {
        await open(page, 'safe.html?save=400');
        await field(page, 'notes').fill('before');
        await page.locator('#save').click();
        await field(page, 'notes').fill('typed during the save');
        await expect.poll(() => page.evaluate(() => (window as unknown as { __host: { saves: number } }).__host.saves)).toBe(1);
        await expect(field(page, 'notes')).toHaveValue('typed during the save');
        await expect(page.locator('#save')).toBeEnabled();
        // The form is drawn again with the version that was saved in its history, around what is being typed
        await expect(page.locator('.history-row')).toHaveCount(2);
        await expect(field(page, 'notes')).toBeFocused();
        await page.keyboard.type('!');
        await expect(field(page, 'notes')).toHaveValue('typed during the save!');
    });

    test('keeps an authenticator key being typed when another part of the form changes', async ({ page }) => {
        await open(page, 'safe.html');
        await page.locator('#authkey-input').fill('ABCDEFGH234');
        await page.locator('[data-icon="3"]').click();
        await expect(page.locator('[data-icon="3"]')).toHaveClass(/selected/);
        await expect(page.locator('#authkey-input')).toHaveValue('ABCDEFGH234');
        await page.locator('#set-totp').click();
        await expect(page.locator('#totp-code')).toHaveText('123456');
        await page.locator('#remove-totp').click();
        await expect(page.locator('#totp-code')).toHaveCount(0);
        await expect(page.locator('#authkey-input')).toHaveValue('');
    });

    test('shows the authenticator key only when it is asked for', async ({ page }) => {
        const errors = await open(page, 'safe.html?key=1');
        const everythingShown = () => page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input, textarea')].map((el) => (el as HTMLInputElement).value)].join('\n'));
        await expect(page.locator('#totp-code')).toHaveText('123456');
        await expect(page.locator('#authkey-input')).toHaveValue('');
        expect(await everythingShown()).not.toContain('JBSWY3DPEHPK3PXP');

        await page.locator('#toggle-authkey').click();
        await expect(page.locator('#authkey-input')).toHaveValue('otpauth://totp/Sample?secret=JBSWY3DPEHPK3PXP');
        await expect(page.locator('#toggle-authkey')).toHaveAttribute('title', 'Hide authenticator key');
        // "Save key" on the key that is shown changes nothing
        await page.locator('#set-totp').click();
        await page.locator('#toggle-authkey').click();
        await expect(page.locator('#authkey-input')).toHaveValue('');
        expect((await sent(page)).map((m) => m.type)).toEqual(['ready', 'revealTotp']);

        // Shown, then hidden again when the form is drawn again
        await page.locator('#toggle-authkey').click();
        await expect(page.locator('#authkey-input')).not.toHaveValue('');
        await page.locator('[data-icon="3"]').click();
        await expect(page.locator('[data-icon="3"]')).toHaveClass(/selected/);
        await expect(page.locator('#authkey-input')).toHaveValue('');
        await expect(page.locator('#toggle-authkey')).toHaveAttribute('title', 'Show authenticator key');
        expect(await everythingShown()).not.toContain('JBSWY3DPEHPK3PXP');
        // And shown when asked for again
        await page.locator('#toggle-authkey').click();
        await expect(page.locator('#authkey-input')).toHaveValue('otpauth://totp/Sample?secret=JBSWY3DPEHPK3PXP');
        expect(errors).toEqual([]);
    });

    test('keeps the caret and the focus when the form is drawn again after a save', async ({ page }) => {
        await open(page, 'safe.html?save=300');
        await field(page, 'username').fill('new.user');
        await page.locator('#save').click();
        await field(page, 'notes').click();
        await field(page, 'notes').evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4));
        await expect(page.locator('#save-status')).toHaveText('Saved.');
        await expect(page.locator('.history-row')).toHaveCount(2); // the form was drawn again
        await expect(field(page, 'notes')).toBeFocused();
        await page.keyboard.type('X');
        await expect(field(page, 'notes')).toHaveValue('LineX one\nLine two');
    });

    test('keeps tags and a field name that are typed and not committed when the form is drawn again', async ({ page }) => {
        const again = () => page.evaluate(() => (window as unknown as { __host: { send(): void } }).__host.send());
        await open(page, 'safe.html');
        await page.locator('#tags-input').press('End');
        await page.locator('#tags-input').pressSequentially(', travel');
        await again();
        await page.waitForTimeout(50);
        await expect(page.locator('#tags-input')).toHaveValue('home, mail, travel');
        await expect(page.locator('#tags-input')).toBeFocused();
        await page.keyboard.type('s');
        await expect(page.locator('#tags-input')).toHaveValue('home, mail, travels');

        const name = page.locator('[data-rename-custom="constructor"]');
        await name.press('End');
        await name.pressSequentially(' note');
        await again();
        await page.waitForTimeout(50);
        await expect(name).toHaveValue('constructor note');
        // Committed, the new name and the tags are the host's
        await name.blur();
        await expect(page.locator('[data-rename-custom="constructor note"]')).toHaveValue('constructor note');
        expect((await sent(page)).filter((m) => m.type === 'setTags').at(-1)).toEqual({ type: 'setTags', tags: ['home', ' mail', ' travels'] });
    });

    test('keeps text the host has not seen yet when an older entry arrives', async ({ page }) => {
        await open(page, 'safe.html');
        await field(page, 'notes').fill('typed');
        // An entry the host sent before the typing reached it: it has seen one message, "ready"
        await page.evaluate(() => {
            const host = (window as unknown as { __host: { view(): { notes: string; icon: number } } }).__host;
            window.postMessage(JSON.parse(JSON.stringify({ type: 'entry', view: { ...host.view(), notes: 'Line one\nLine two', icon: 5 }, dirty: true, seen: 1 })), '*');
        });
        await expect(page.locator('[data-icon="5"]')).toHaveClass(/selected/);
        await expect(field(page, 'notes')).toHaveValue('typed');
        // One that has seen it shows the host's text
        await page.evaluate(() => (window as unknown as { __host: { draft: { values: Record<string, string> }; send(): void } }).__host.send());
        await expect(page.locator('[data-icon="0"]')).toHaveClass(/selected/);
        await expect(field(page, 'notes')).toHaveValue('typed');
    });

    test('gives a value typed just after a rename to the renamed field', async ({ page }) => {
        await open(page, 'safe.html');
        await page.evaluate(() => {
            const name = document.querySelector<HTMLInputElement>('[data-rename-custom="constructor"]')!;
            const value = document.querySelector<HTMLInputElement>('[data-custom-input="constructor"]')!;
            name.value = 'Door code';
            name.dispatchEvent(new Event('change', { bubbles: true }));
            // Before the host has answered: the field still has its old name here
            value.value = '4321';
            value.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await expect(page.locator('[data-custom-input="Door code"]')).toHaveValue('4321');
        await expect(page.locator('[data-custom-input]')).toHaveCount(2);
    });

    test('shows the old name again when a custom field cannot take the new one', async ({ page }) => {
        await open(page, 'safe.html');
        const name = page.locator('[data-rename-custom="constructor"]');
        await name.fill('Title');
        await name.blur();
        await expect(page.locator('[data-rename-custom="constructor"]')).toHaveValue('constructor');
    });
});

test.describe('locked safe view', () => {
    test('shows the safe and key file, and sends the action pressed', async ({ page }) => {
        const errors = await open(page, 'safe-locked.html?key=1&missing=1');
        await expect(page.locator('.row-name').first()).toHaveText('<b>mine.kdbx');
        await expect(page.locator('.row-name').nth(1)).toHaveText('sample.keyx');
        await expect(page.locator('.warn')).toHaveCount(2);
        await page.getByRole('button', { name: 'Unlock Safe' }).click();
        await page.getByRole('button', { name: 'Stop using a key file' }).click();
        await expect(page.getByText('Unlocks with the master password alone.')).toBeVisible();
        expect((await sent(page)).map((m) => m.type)).toEqual(['unlock', 'clearKeyFile']);
        expect(errors).toEqual([]);
    });

    test('offers to create or open a safe when there is none, and asks for a licence without Pro', async ({ page }) => {
        await open(page, 'safe-locked.html?safe=none');
        await expect(page.getByRole('button', { name: 'Create New Safe' })).toBeVisible();
        await open(page, 'safe-locked.html?pro=0');
        await page.getByRole('button', { name: 'Enter Licence Key' }).click();
        expect((await sent(page)).map((m) => m.type)).toEqual(['licence']);
    });
});

test.describe('kanban sidebar', () => {
    test('names the board as text and switches to another by typing', async ({ page }) => {
        const errors = await open(page, 'kanban-sidebar.html');
        await expect(page.locator('.board-name')).toHaveText('Team Plan');
        await page.locator('#board-switcher-input').fill('gard');
        await expect(page.locator('.board-ac-option')).toHaveText(['Home & <i>garden</i>']);
        await page.locator('#board-switcher-input').press('ArrowDown');
        await page.locator('#board-switcher-input').press('Enter');
        await expect(page.locator('.board-name')).toHaveText('Home & <i>garden</i>');
        expect(errors).toEqual([]);
    });

    test('keeps the text being typed when the board changes elsewhere', async ({ page }) => {
        await open(page, 'kanban-sidebar.html');
        await page.locator('#board-switcher-input').pressSequentially('read');
        await page.evaluate(() => (window as unknown as { __host: { send(): void } }).__host.send());
        await page.waitForTimeout(100);
        await expect(page.locator('#board-switcher-input')).toHaveValue('read');
        await expect(page.locator('#board-switcher-input')).toBeFocused();
        await expect(page.locator('.board-ac-option')).toHaveText(['Reading']);
    });

    test('offers to select or create a board when none is selected', async ({ page }) => {
        await open(page, 'kanban-sidebar.html?board=none');
        await page.getByRole('button', { name: 'Select Board' }).click();
        await expect(page.locator('.board-name')).toHaveText('Team Plan');
    });
});

test.describe('backlinks panel', () => {
    for (const query of ['', '?grouped=1', '?wrap=1']) {
        test(`shows every name and path as text and opens the line clicked ${query}`, async ({ page }) => {
            const errors = await open(page, `backlinks.html${query}`);
            await expect(page.getByRole('heading', { name: 'Backlinks: Seeds' })).toBeVisible();
            const places = page.locator('[data-navigate]');
            expect(await places.count()).toBeGreaterThan(6);
            for (let i = 0; i < await places.count(); i++) {
                await places.nth(i).click();
                expect((await sent(page)).at(-1)).toEqual({ command: 'navigate', pagePath: await places.nth(i).getAttribute('data-navigate'), line: Number(await places.nth(i).getAttribute('data-line')) });
            }
            expect(await injected(page)).toBe(0);
            const paths = new Set((await sent(page)).map((m) => m.pagePath));
            expect([...paths].sort()).toEqual(['Garden plan.md', 'Journal/2026-01-05.md', "Reader's notes & <b>more</b>.md", 'Seeds.md', "x&#39;,0);window.__injected=1;(&#39;.md", '日本.md', '日記.md'].sort());
            expect(errors).toEqual([]);
        });
    }

    test('collapses the one group clicked', async ({ page }) => {
        await open(page, 'backlinks.html?grouped=1');
        const headers = page.locator('[data-toggle-group]');
        const bodies = page.locator('.chain-group-body');
        expect(await headers.count()).toBe(await bodies.count());
        for (let i = 0; i < await headers.count(); i++) {
            await headers.nth(i).click();
            await expect(page.locator('.chain-group-body.collapsed')).toHaveCount(i + 1);
            await expect(bodies.nth(i)).toHaveClass(/collapsed/);
        }
    });

    test('switches between flat and grouped, compact and wrapped', async ({ page }) => {
        await open(page, 'backlinks.html');
        await page.getByText('Grouped', { exact: true }).click();
        await expect(page.locator('.chain-group').first()).toBeVisible();
        await page.getByText('Wrap', { exact: true }).click();
        await expect(page.locator('.context-wrap').first()).toBeVisible();
        await page.getByText('Flat', { exact: true }).click();
        await expect(page.locator('.flat-page-group').first()).toBeVisible();
    });

    test('says when nothing links to the page', async ({ page }) => {
        await open(page, 'backlinks.html?page=Nothing links here');
        await expect(page.getByText('No backlinks found for this page.')).toBeVisible();
    });
});
