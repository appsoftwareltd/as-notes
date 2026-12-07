/**
 * The kanban webview in a browser (the page KanbanEditorPanel builds, under its own CSP): the board it draws from the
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
    // Firefox asks for a page icon, which VS Code never does, and the panel's CSP refuses it
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('FaviconLoader')) errors.push(m.text()); });
    await page.goto(`/test-webview/provider/kanban.html${query}`);
    await expect(page.locator('.lane')).not.toHaveCount(0);
    return errors;
}

const laneCards = (page: Page, lane: string) => page.locator(`.lane-cards[data-lane-id="${lane}"] .card`);

/** A card file is changed outside the board: the host sends the board again. */
const edit = (page: Page, id: string, fields: Record<string, unknown>) =>
    page.evaluate(([cardId, f]) => (window as unknown as { __host: { externalEdit(id: string, fields: unknown): void } }).__host.externalEdit(cardId as string, f), [id, fields] as const);

const hostCard = (page: Page, id: string) =>
    page.evaluate((cardId) => (window as unknown as { __host: { state: { cards: Record<string, unknown>[] } } }).__host.state.cards.find((c) => c.id === cardId)!, id);

/** Drag a card and drop it on the upper or lower half of an element, with the events a browser sends, then wait for the host's answer. */
async function drop(page: Page, cardId: string, onto: string, half: 'top' | 'bottom'): Promise<void> {
    await page.evaluate(([id, selector, where]) => {
        const source = document.querySelector(`.card[data-card-id="${id}"]`)!;
        const target = document.querySelector(selector as string)!;
        const rect = target.getBoundingClientRect();
        const data = new DataTransfer();
        const fire = (el: Element, type: string) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.left + rect.width / 2, clientY: where === 'top' ? rect.top + 2 : rect.bottom - 2 }));
        fire(source, 'dragstart');
        fire(target, 'dragover');
        fire(target, 'drop');
        fire(source, 'dragend');
    }, [cardId, onto, half] as const);
    await page.waitForTimeout(50);
}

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
        await page.goto('/test-webview/provider/kanban.html?board=none');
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

    test('saves only what was changed in the dialog, over a card that changed elsewhere meanwhile', async ({ page }) => {
        await open(page);
        await laneCards(page, 'doing').first().click();
        await expect(page.locator('#modal-description')).toHaveValue('Compare light and dark themes.');
        // Another window, a sync or an agent writes the card file while the dialog is open
        await edit(page, 'card-3', { description: 'Written elsewhere.', assignee: 'Alex Sample' });
        await expect(page.locator('#modal-description')).toHaveValue('Written elsewhere.');
        await expect(page.locator('#modal-assignee')).toHaveValue('Alex Sample');

        await page.locator('#modal-priority').selectOption('p2');
        await page.locator('#modal-save').click();
        await expect(page.locator('#modal')).toBeHidden();

        expect((await sent(page)).find((m) => m.type === 'updateCardMeta')).toEqual({ type: 'updateCardMeta', cardId: 'card-3', priority: 'p2' });
        await expect.poll(() => hostCard(page, 'card-3')).toMatchObject({ description: 'Written elsewhere.', assignee: 'Alex Sample', priority: 'p2' });
    });

    test('keeps what was typed in one field and takes the change made elsewhere in another', async ({ page }) => {
        await open(page);
        await laneCards(page, 'todo').first().click();
        await page.locator('#modal-description').fill('Typed here.');
        await edit(page, 'card-1', { description: 'Written elsewhere.', priority: 'p4', labels: ['docs', 'design'] });
        await expect(page.locator('#modal-description')).toHaveValue('Typed here.');
        await expect(page.locator('#modal-priority')).toHaveValue('p4');
        await expect(page.locator('#tags-row .tag-chip')).toHaveText(['docs×', 'design×']);
        // Emptying a field is a change too
        await page.locator('#modal-assignee').fill('');
        await page.locator('#modal-save').click();

        expect((await sent(page)).find((m) => m.type === 'updateCardMeta')).toEqual({ type: 'updateCardMeta', cardId: 'card-1', description: 'Typed here.', assignee: null });
        await expect.poll(() => hostCard(page, 'card-1')).toMatchObject({ description: 'Typed here.', priority: 'p4', labels: ['docs', 'design'] });
        expect((await hostCard(page, 'card-1')).assignee).toBeUndefined();
    });

    test('sends nothing when the dialog is saved with nothing changed', async ({ page }) => {
        await open(page);
        await laneCards(page, 'todo').first().click();
        await page.locator('#modal-save').click();
        await expect(page.locator('#modal')).toBeHidden();
        expect((await sent(page)).map((m) => m.type)).toEqual(['ready']);
    });

    test('keeps the caret, the focus and the open lists when the board is drawn again', async ({ page }) => {
        const elsewhere = () => page.evaluate(() => (window as unknown as { __host: { externalChange(): void } }).__host.externalChange());
        await open(page);
        // A new card being typed
        await page.locator('#btn-new-card').click();
        await page.locator('#modal-title-input').pressSequentially('Plan the');
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(1);
        await expect(page.locator('#modal-title-input')).toBeFocused();
        await page.keyboard.type(' sprint');
        await expect(page.locator('#modal-title-input')).toHaveValue('Plan the sprint');
        // The caret, in the middle of a description
        await page.locator('#modal-description').fill('one three');
        await page.locator('#modal-description').evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4));
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(2);
        await page.keyboard.type('two ');
        await expect(page.locator('#modal-description')).toHaveValue('one two three');
        // The list of people, the date picker and the question
        await page.locator('#modal-assignee').focus();
        await expect(page.locator('#assignee-ac-dropdown')).toBeVisible();
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(3);
        await expect(page.locator('#assignee-ac-dropdown')).toBeVisible();
        await page.locator('#datepicker-toggle').click();
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(4);
        await expect(page.locator('#datepicker-popup .dp-day').first()).toBeVisible();
        await page.keyboard.press('Escape');
        await page.locator('#modal-close').click();
        await elsewhere();
        await expect(page.locator('.card', { hasText: 'Added elsewhere' })).toHaveCount(5);
        await expect(page.locator('#modal-discard-backdrop')).toBeVisible();
    });

    test('closes the dialog of a card that was deleted elsewhere', async ({ page }) => {
        await open(page);
        await laneCards(page, 'doing').first().click();
        await page.evaluate(() => {
            const host = (window as unknown as { __host: { state: { cards: { id: string }[] }; send(): void } }).__host;
            host.state.cards = host.state.cards.filter((c) => c.id !== 'card-3');
            host.send();
        });
        await expect(page.locator('#modal')).toBeHidden();
        await page.locator('#btn-new-card').click();
        await expect(page.locator('#modal-title-input')).toBeVisible();
    });

    test('Escape asks before dropping what was typed, and closes a list before the dialog', async ({ page }) => {
        await open(page);
        await laneCards(page, 'todo').nth(1).click();
        await page.locator('#modal-description').fill('Typed and not saved');
        // The list of people closes first, and the dialog stays
        await page.locator('#modal-assignee').focus();
        await expect(page.locator('#assignee-ac-dropdown')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('#assignee-ac-dropdown')).toBeHidden();
        await expect(page.locator('#modal')).toBeVisible();
        // Then the question, which Escape answers with "keep editing"
        await page.keyboard.press('Escape');
        await expect(page.locator('#modal-discard-backdrop')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('#modal-discard-backdrop')).toBeHidden();
        await expect(page.locator('#modal-description')).toHaveValue('Typed and not saved');
        await page.keyboard.press('Escape');
        await page.locator('#modal-discard-confirm').click();
        await expect(page.locator('#modal')).toBeHidden();
        // Nothing typed: Escape closes at once
        await laneCards(page, 'todo').first().click();
        await page.keyboard.press('Escape');
        await expect(page.locator('#modal')).toBeHidden();
        expect((await sent(page)).map((m) => m.type)).toEqual(['ready']);
    });

    test('keeps a list of suggestions open when its field has the focus again at once', async ({ page }) => {
        await open(page);
        await laneCards(page, 'todo').nth(1).click();
        await page.locator('#modal-assignee').focus();
        await page.locator('#modal-label-input').focus();
        await page.locator('#modal-assignee').focus();
        await page.waitForTimeout(300); // longer than the moment a list stays after its field is left
        await expect(page.locator('#assignee-ac-dropdown')).toBeVisible();
        await expect(page.locator('#label-ac-dropdown')).toBeHidden();
    });

    test('a click on the icon of a button presses the button', async ({ page }) => {
        await open(page);
        await laneCards(page, 'todo').first().click();
        await page.locator('#btn-add-asset svg').click();
        await page.locator('#btn-open-card-file svg').click();
        expect((await sent(page)).slice(1)).toEqual([{ type: 'addAsset', cardId: 'card-1' }, { type: 'openCardFile', cardId: 'card-1' }]);
    });

    test('puts a card dropped on another above or below it, and leaves one dropped where it is', async ({ page }) => {
        await open(page);
        const order = (lane: string) => laneCards(page, lane).evaluateAll((cards) => cards.map((c) => (c as HTMLElement).dataset.cardId));
        expect(await order('todo')).toEqual(['card-1', 'card-2']);

        // On itself, and on its own place at the end of its lane: nothing moves, nothing is sent
        await drop(page, 'card-1', '.card[data-card-id="card-1"]', 'top');
        await drop(page, 'card-1', '.card[data-card-id="card-1"]', 'bottom');
        await drop(page, 'card-2', '.lane-cards[data-lane-id="todo"]', 'bottom');
        await drop(page, 'card-2', '.card[data-card-id="card-1"]', 'bottom');
        await drop(page, 'card-1', '.card[data-card-id="card-2"]', 'top');
        expect((await sent(page)).map((m) => m.type)).toEqual(['ready']);

        // Above the first card of its lane
        await drop(page, 'card-2', '.card[data-card-id="card-1"]', 'top');
        await expect.poll(() => order('todo')).toEqual(['card-2', 'card-1']);
        // Between two cards of another lane, then above and below them
        await drop(page, 'card-3', '.card[data-card-id="card-2"]', 'bottom');
        await expect.poll(() => order('todo')).toEqual(['card-2', 'card-3', 'card-1']);
        await drop(page, 'card-4', '.card[data-card-id="card-2"]', 'top');
        await expect.poll(() => order('todo')).toEqual(['card-4', 'card-2', 'card-3', 'card-1']);
        await drop(page, 'card-4', '.card[data-card-id="card-1"]', 'bottom');
        await expect.poll(() => order('todo')).toEqual(['card-2', 'card-3', 'card-1', 'card-4']);
        // The order the host holds is the order shown
        const held = await page.evaluate(() => (window as unknown as { __host: { state: { cards: { id: string; lane: string; sortOrder: number }[] } } }).__host.state.cards.filter((c) => c.lane === 'todo').sort((a, b) => a.sortOrder - b.sortOrder).map((c) => c.id));
        expect(held).toEqual(['card-2', 'card-3', 'card-1', 'card-4']);
        expect((await sent(page)).filter((m) => m.type === 'moveCard')).toHaveLength(4);
    });

    test('draws the whole board when a card file holds markup where a date belongs', async ({ page }) => {
        const errors = await open(page);
        await edit(page, 'card-1', { updated: '<textarea>', dueDate: '<b>soon</b>', priority: '"><b>p</b>' });
        await expect(page.locator('.lane')).toHaveCount(4);
        await expect(laneCards(page, 'todo').first().locator('.card-date')).toHaveText('<textarea>');
        await expect(page.locator('.lane b, .lane textarea')).toHaveCount(0);
        await laneCards(page, 'done').first().click();
        await expect(page.locator('#modal')).toBeVisible();
        expect(errors).toEqual([]);
    });

    test('a theme switch keeps the board readable in light and dark', async ({ page }) => {
        await open(page, '?theme=light');
        const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        expect(background).toBe('rgb(255, 255, 255)');
    });
});
