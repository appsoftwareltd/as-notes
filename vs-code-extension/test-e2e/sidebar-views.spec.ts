/**
 * The Tasks, Search and Calendar sidebar views in a browser (test-webview/*.html), with fake
 * providers that send the data the extension would. Each view draws its data, and a click or
 * a key press sends the provider the message that opens a page, toggles a task or opens a
 * journal day.
 */
import { expect, test, type Page } from '@playwright/test';

type Sent = { type: string; [key: string]: unknown };
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent);

function watchErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    return errors;
}

test.describe('tasks view', () => {
    test('draws the toolbar without a Content-Security-Policy violation', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/tasks.html');
        await expect(page.getByText('Order seeds')).toBeVisible();
        expect(errors.filter((e) => /Content.Security.Policy/i.test(e))).toEqual([]);
    });

    test('lists the open tasks grouped by page, and hides done ones by default', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/tasks.html');
        await expect(page.getByText('Order seeds')).toBeVisible();
        await expect(page.getByText('Finish chapter 3')).toBeVisible();
        await expect(page.getByText('Call the supplier')).toHaveCount(0);
        // The switch is drawn over its checkbox, so a person clicks the switch
        await page.locator('label.toggle-switch', { has: page.locator('#chk-todo-only') }).click();
        await expect(page.locator('#chk-todo-only')).not.toBeChecked();
        await expect(page.getByText('Call the supplier')).toBeVisible();
        expect(errors).toEqual([]);
    });

    test('filters by page name', async ({ page }) => {
        await page.goto('/test-webview/tasks.html');
        const clear = page.locator('#btn-page-filter-clear');
        await expect(clear).toBeHidden();
        await page.locator('#page-filter').fill('reading');
        await expect(page.getByText('Finish chapter 3')).toBeVisible();
        await expect(page.getByText('Order seeds')).toHaveCount(0);
        await clear.click();
        await expect(page.getByText('Order seeds')).toBeVisible();
        await expect(clear).toBeHidden();
    });

    test('ticking a task tells the provider which line to toggle', async ({ page }) => {
        await page.goto('/test-webview/tasks.html');
        const row = page.locator('.task-row', { hasText: 'Order seeds' });
        await row.locator('.task-toggle').click();
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'toggleTask')).toMatchObject({ pagePath: 'Projects/Garden plan.md', line: 3 });
    });

    test('clicking a task opens its line', async ({ page }) => {
        await page.goto('/test-webview/tasks.html');
        await page.locator('.task-row', { hasText: 'Finish chapter 3' }).click({ position: { x: 120, y: 8 } });
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'navigateTo')).toMatchObject({ pagePath: 'Reading list.md', line: 7 });
    });
});

test.describe('search view', () => {
    test('suggests pages and aliases as you type, and Enter opens the chosen one', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/search.html');
        await page.locator('#search-input').fill('seed');
        await expect(page.locator('#dropdown')).toContainText('Seed catalogue');
        await page.locator('#search-input').press('ArrowDown');
        await page.locator('#search-input').press('Enter');
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'navigateTo')).toMatchObject({ pageFileName: 'Garden plan', kind: 'alias' });
        expect(errors).toEqual([]);
    });

    test('shows nothing for text no page matches', async ({ page }) => {
        await page.goto('/test-webview/search.html');
        await page.locator('#search-input').fill('zzzz-no-such-page');
        await expect(page.locator('#dropdown')).not.toContainText('Garden plan');
        await expect(page.locator('#goto-btn')).toBeDisabled();
    });
});

test.describe('calendar view', () => {
    test('marks days that have a journal entry, and a click opens that day', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/calendar.html');
        const now = new Date();
        const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const day = page.locator(`.cal-day[data-date="${iso}"]`);
        await expect(day).toBeVisible();
        await day.click();
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'openJournal')).toEqual({ type: 'openJournal', date: iso });
        expect(errors).toEqual([]);
    });

    test('moves between months and across a year', async ({ page }) => {
        await page.goto('/test-webview/calendar.html');
        const title = page.locator('.cal-title, .cal-month, .cal-header').first();
        const start = await title.innerText();
        for (let i = 0; i < 12; i++) await page.locator('#btn-next').click();
        await expect(title).not.toHaveText(start);
        for (let i = 0; i < 12; i++) await page.locator('#btn-prev').click();
        await expect(title).toHaveText(start);
    });
});

test.describe('search view, while the index changes', () => {
    type Host = { __host: { send(type: string, payload: unknown): void; entries: unknown[] } };
    const update = (page: Page) => page.evaluate(() => { const { __host: h } = window as unknown as Host; h.send('update', { entries: h.entries }); });

    test('does not open the list again after it was closed', async ({ page }) => {
        await page.goto('/test-webview/search.html');
        const input = page.locator('#search-input');
        await input.fill('garden');
        await expect(page.locator('#dropdown')).toBeVisible();
        await input.press('Escape');
        await expect(page.locator('#dropdown')).toBeHidden();
        await update(page);
        await page.waitForTimeout(100);
        await expect(page.locator('#dropdown')).toBeHidden();
    });

    test('keeps the list open when focus comes straight back', async ({ page }) => {
        await page.goto('/test-webview/search.html');
        const input = page.locator('#search-input');
        await input.fill('garden');
        await input.blur();
        await input.focus();
        await page.waitForTimeout(300);
        await expect(page.locator('#dropdown')).toBeVisible();
    });

    test('keeps the highlighted entry when others are added before it', async ({ page }) => {
        await page.goto('/test-webview/search.html');
        const input = page.locator('#search-input');
        await input.fill('a');
        await input.press('ArrowDown');
        await input.press('ArrowDown');
        const chosen = await page.locator('.dropdown-item-active .entry-label').innerText();
        await page.evaluate(() => { const { __host: h } = window as unknown as Host; h.entries.unshift({ label: 'A new page', detail: '', pagePath: 'A new page.md', pageFileName: 'A new page', kind: 'page' }); });
        await update(page);
        await expect(page.locator('.dropdown-item').first()).toContainText('A new page');
        await expect(page.locator('.dropdown-item-active .entry-label')).toHaveText(chosen);
    });

    test('lets go of a chosen page that is gone', async ({ page }) => {
        await page.goto('/test-webview/search.html');
        await page.locator('#search-input').fill('reading');
        await page.locator('#search-input').press('ArrowDown');
        await page.locator('.dropdown-item').first().dispatchEvent('mousedown');
        await expect(page.locator('#goto-btn')).toBeEnabled();
        await page.evaluate(() => { const { __host: h } = window as unknown as Host; h.entries.length = 1; });
        await update(page);
        await expect(page.locator('#goto-btn')).toBeDisabled();
    });
});
