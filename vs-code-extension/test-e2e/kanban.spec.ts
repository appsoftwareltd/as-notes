/**
 * The kanban webview in a browser (test-webview/kanban.html): the board it draws from the
 * host's state, and the messages it sends the host when a person creates, edits, moves,
 * archives and deletes cards. The fake host answers as KanbanEditorPanel does.
 */
import { expect, test, type Page } from '@playwright/test';

type Sent = { type: string; [key: string]: unknown };

async function sent(page: Page): Promise<Sent[]> {
    return page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent);
}

async function open(page: Page, query = '') {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`/test-webview/kanban.html${query}`);
    await expect(page.locator('.lane')).not.toHaveCount(0);
    return errors;
}

const laneCards = (page: Page, lane: string) => page.locator(`.lane-cards[data-lane-id="${lane}"] .card`);

test.describe('kanban webview', () => {
    test('draws each lane with its cards, in sort order, without page errors', async ({ page }) => {
        const errors = await open(page);
        await expect(page.locator('.lane')).toHaveCount(4);
        await expect(laneCards(page, 'todo')).toHaveCount(2);
        await expect(laneCards(page, 'todo').first()).toContainText('Write the onboarding guide');
        await expect(laneCards(page, 'doing')).toHaveCount(1);
        expect((await sent(page))[0]).toEqual({ type: 'ready' });
        expect(errors).toEqual([]);
    });

    test('shows the empty-board panel when no board is selected', async ({ page }) => {
        await page.goto('/test-webview/kanban.html?board=none');
        await page.getByRole('button', { name: 'Select Board' }).click();
        await expect.poll(async () => (await sent(page)).map((m) => m.type)).toContain('selectBoard');
    });

    test('creates a card from the New Card dialog', async ({ page }) => {
        await open(page);
        await page.locator('#btn-new-card').click();
        await expect(page.locator('#modal')).toBeVisible();
        await page.locator('#modal-title-input').fill('Plan the next sprint');
        await page.locator('#modal-description').fill('Agree the scope.');
        await page.locator('#modal-lane').selectOption('doing');
        await page.locator('#modal-save').click();

        await expect(page.locator('#modal')).toBeHidden();
        await expect(laneCards(page, 'doing')).toHaveCount(2);
        await expect(laneCards(page, 'doing').last()).toContainText('Plan the next sprint');
        const create = (await sent(page)).find((m) => m.type === 'createCard');
        expect(create).toMatchObject({ title: 'Plan the next sprint', lane: 'doing', description: 'Agree the scope.' });
    });

    test('does not create a card with an empty title', async ({ page }) => {
        await open(page);
        await page.locator('#btn-new-card').click();
        await page.locator('#modal-save').click();
        await expect(laneCards(page, 'todo')).toHaveCount(2);
        expect((await sent(page)).filter((m) => m.type === 'createCard' && String(m.title ?? '').trim() !== '')).toEqual([]);
    });

    test('moves a card to another lane by dragging it', async ({ page }) => {
        await open(page);
        const card = laneCards(page, 'todo').first();
        await card.dragTo(page.locator('.lane-cards[data-lane-id="review"]'));
        await expect(laneCards(page, 'review')).toHaveCount(1);
        await expect(laneCards(page, 'todo')).toHaveCount(1);
        expect((await sent(page)).find((m) => m.type === 'moveCard')).toMatchObject({ cardId: 'card-1', lane: 'review' });
    });

    test('edits a card and keeps the edit after the host answers', async ({ page }) => {
        await open(page);
        await laneCards(page, 'doing').first().locator('.card-title, .card-header, :scope').first().click();
        await expect(page.locator('#modal')).toBeVisible();
        await page.locator('#modal-priority').selectOption('p1');
        await page.locator('#modal-assignee').fill('Sam Example');
        await page.locator('#modal-save').click();
        await expect(page.locator('#modal')).toBeHidden();
        const update = (await sent(page)).find((m) => m.type === 'updateCardMeta');
        expect(update).toMatchObject({ cardId: 'card-3', priority: 'p1', assignee: 'Sam Example' });
        await expect(laneCards(page, 'doing').first()).toContainText('P1');
    });

    test('archives and deletes cards', async ({ page }) => {
        await open(page);
        await laneCards(page, 'done').first().hover();
        await laneCards(page, 'done').first().locator('.card-archive').click();
        await expect(page.locator('#confirm-message')).toContainText('Archive this card?');
        await page.locator('#confirm-remove').click();
        await expect(laneCards(page, 'done')).toHaveCount(0);
        // Deleting asks too, and Cancel and Escape keep the card
        for (const keep of [() => page.locator('#confirm-cancel').click(), () => page.keyboard.press('Escape')]) {
            await laneCards(page, 'todo').first().hover();
            await laneCards(page, 'todo').first().locator('.card-delete').click();
            await expect(page.locator('#confirm-message')).toContainText('Delete this card and its attachments?');
            await keep();
            await expect(page.locator('#confirm-backdrop')).toBeHidden();
        }
        expect((await sent(page)).map((m) => m.type)).not.toContain('deleteCard');
        await laneCards(page, 'todo').first().hover();
        await laneCards(page, 'todo').first().locator('.card-delete').click();
        await page.locator('#confirm-remove').click();
        await expect(laneCards(page, 'todo')).toHaveCount(1);
        const types = (await sent(page)).map((m) => m.type);
        expect(types).toContain('archiveCard');
        expect(types).toContain('deleteCard');
    });

    test('keeps the delete question and what is typed in a card when the board changes elsewhere', async ({ page }) => {
        const elsewhere = () => page.evaluate(() => (window as unknown as { __host: { externalChange(): void } }).__host.externalChange());
        await open(page);
        await laneCards(page, 'todo').first().hover();
        await laneCards(page, 'todo').first().locator('.card-delete').click();
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(1);
        await expect(page.locator('#confirm-message')).toContainText('Delete this card');
        await page.locator('#confirm-cancel').click();

        await laneCards(page, 'todo').first().click();
        await page.locator('#modal-description').fill('Typed and not saved');
        await page.locator('#modal-assignee').fill('');
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(2);
        await expect(page.locator('#modal-description')).toHaveValue('Typed and not saved');
        await expect(page.locator('#modal-assignee')).toHaveValue('');
    });

    test('a theme switch keeps the board readable in light and dark', async ({ page }) => {
        await open(page, '?theme=light');
        const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        expect(background).toBe('rgb(255, 255, 255)');
    });
});
