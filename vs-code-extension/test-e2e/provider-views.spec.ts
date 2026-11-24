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
