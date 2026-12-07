/**
 * The Tasks, Search and Calendar sidebar views in a browser, in the HTML their own providers give
 * VS Code and under the providers' own Content-Security-Policy, with a fake host that sends the
 * data the extension would. Each view draws its data, and a click or
 * a key press sends the provider the message that opens a page, toggles a task or opens a
 * journal day.
 */
import { expect, test, type Page } from '@playwright/test';

type Sent = { type: string; [key: string]: unknown };
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent);

function watchErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Firefox asks for a page icon, which VS Code never does, and the provider's policy refuses it
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('FaviconLoader')) errors.push(m.text()); });
    return errors;
}

test.describe('tasks view', () => {
    test('draws the toolbar without a Content-Security-Policy violation', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/provider/tasks.html');
        await expect(page.getByText('Order seeds')).toBeVisible();
        expect(errors.filter((e) => /Content.Security.Policy/i.test(e))).toEqual([]);
    });

    test('lists the open tasks grouped by page, and hides done ones by default', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/provider/tasks.html');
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
        await page.goto('/test-webview/provider/tasks.html');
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
        await page.goto('/test-webview/provider/tasks.html');
        const row = page.locator('.task-row', { hasText: 'Order seeds' });
        await row.locator('.task-toggle').click();
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'toggleTask')).toMatchObject({ pagePath: 'Projects/Garden plan.md', line: 3 });
    });

    test('clicking a task opens its line', async ({ page }) => {
        await page.goto('/test-webview/provider/tasks.html');
        await page.locator('.task-row', { hasText: 'Finish chapter 3' }).click({ position: { x: 120, y: 8 } });
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'navigateTo')).toMatchObject({ pagePath: 'Reading list.md', line: 7 });
    });
});

test.describe('each view, as its provider builds it', () => {
    const violation = (page: Page) => page.evaluate(() => (window as unknown as { __cspViolation: string | null }).__cspViolation);

    // What each view draws once its script has run and its host has sent the sample data
    for (const [view, drawn] of [['tasks', '.task-row'], ['search', '#search-input'], ['calendar', '.cal-day']] as const) {
        test(`${view} loads its script and styles under the provider's own policy`, async ({ page }) => {
            const errors = watchErrors(page);
            await page.goto(`/test-webview/provider/${view}.html`);
            await expect(page.locator(drawn).first()).toBeVisible();
            // Styled by the view's own stylesheet, not left as bare markup
            expect(await page.evaluate(() => [...document.styleSheets].filter((sheet) => sheet.href?.includes('/dist/webview/')).length)).toBe(1);
            // The policy is the provider's: nothing but its own styles and its nonce's scripts
            const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
            expect(policy).toMatch(/^default-src 'none'; style-src 'self'; script-src 'nonce-[A-Za-z0-9]+';$/);
            expect(await violation(page)).toBeNull();
            expect(errors).toEqual([]);
        });
    }

    test('the tasks view opens with the filters that were saved', async ({ page }) => {
        // The provider writes the saved filters into the page: grouped by priority, done tasks shown
        await page.goto('/test-webview/provider/tasks.html?groupBy=priority&showTodoOnly=0&waitingOnly=0');
        await expect(page.locator('[data-groupby="priority"]')).toHaveClass(/pill-active/);
        await expect(page.locator('[data-groupby="page"]')).not.toHaveClass(/pill-active/);
        await expect(page.locator('#chk-todo-only')).not.toBeChecked();
        await expect(page.getByText('Call the supplier')).toBeVisible();

        // With nothing saved it opens on its defaults, and a change is sent to be saved
        await page.goto('/test-webview/provider/tasks.html');
        await expect(page.locator('[data-groupby="page"]')).toHaveClass(/pill-active/);
        await expect(page.locator('#chk-todo-only')).toBeChecked();
        await page.locator('[data-groupby="priority"]').click();
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'saveFilterState')).toMatchObject({ groupBy: 'priority', showTodoOnly: true, waitingOnly: false });
    });
});

test.describe('search view', () => {
    test('suggests pages and aliases as you type, and Enter opens the chosen one', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/provider/search.html');
        await page.locator('#search-input').fill('seed');
        await expect(page.locator('#dropdown')).toContainText('Seed catalogue');
        await page.locator('#search-input').press('ArrowDown');
        await page.locator('#search-input').press('Enter');
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'navigateTo')).toMatchObject({ pageFileName: 'Seed catalogue', kind: 'alias', pagePath: 'Projects/Garden plan.md' });
        expect(errors).toEqual([]);
    });

    test('shows nothing for text no page matches', async ({ page }) => {
        await page.goto('/test-webview/provider/search.html');
        await page.locator('#search-input').fill('zzzz-no-such-page');
        await expect(page.locator('#dropdown')).not.toContainText('Garden plan');
        await expect(page.locator('#goto-btn')).toBeDisabled();
    });
});

test.describe('calendar view', () => {
    test('marks days that have a journal entry, and a click opens that day', async ({ page }) => {
        const errors = watchErrors(page);
        await page.goto('/test-webview/provider/calendar.html');
        const now = new Date();
        const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const day = page.locator(`.cal-day[data-date="${iso}"]`);
        await expect(day).toBeVisible();
        // The host has an entry for today and for the first of the month, and for no other day
        const first = `${iso.slice(0, 8)}01`;
        await expect(day).toHaveClass(/cal-has-journal/);
        await expect(page.locator(`.cal-day[data-date="${first}"]`).first()).toHaveClass(/cal-has-journal/);
        const marked = await page.locator('.cal-has-journal').evaluateAll((cells) => [...new Set(cells.map((cell) => (cell as HTMLElement).dataset.date))].sort());
        expect(marked).toEqual([...new Set([first, iso])].sort());
        await day.click();
        await expect.poll(async () => (await sent(page)).find((m) => m.type === 'openJournal')).toEqual({ type: 'openJournal', date: iso });
        expect(errors).toEqual([]);
    });

    test('moves between months and across a year', async ({ page }) => {
        await page.goto('/test-webview/provider/calendar.html');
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
        await page.goto('/test-webview/provider/search.html');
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
        await page.goto('/test-webview/provider/search.html');
        const input = page.locator('#search-input');
        await input.fill('garden');
        await input.blur();
        await input.focus();
        await page.waitForTimeout(300);
        await expect(page.locator('#dropdown')).toBeVisible();
    });

    test('keeps the highlighted entry when others are added before it', async ({ page }) => {
        await page.goto('/test-webview/provider/search.html');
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
        await page.goto('/test-webview/provider/search.html');
        await page.locator('#search-input').fill('reading');
        await page.locator('#search-input').press('ArrowDown');
        await page.locator('.dropdown-item').first().dispatchEvent('mousedown');
        await expect(page.locator('#goto-btn')).toBeEnabled();
        await page.evaluate(() => { const { __host: h } = window as unknown as Host; h.entries.length = 1; });
        await update(page);
        await expect(page.locator('#goto-btn')).toBeDisabled();
    });
});
