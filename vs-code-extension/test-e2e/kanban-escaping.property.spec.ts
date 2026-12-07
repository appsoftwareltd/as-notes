/**
 * Card text comes from markdown files a person, a sync or another program wrote. Whatever a
 * card's title, description, assignee, labels, dates, priority, entries and attachment names
 * hold, and whatever the board's name, lanes, people and labels are called, the board and the
 * card dialog must show it as text: it must never become an element or an attribute in the
 * webview. Checked over random text that looks like HTML, by comparing the elements and
 * attributes drawn with those drawn for plain text.
 *
 * Fixed seed and run count. `KANBAN_FUZZ_RUNS` and `KANBAN_FUZZ_SEED` change them.
 */
import { expect, test, type Page } from '@playwright/test';
import fc from 'fast-check';

const runs = Number(process.env.KANBAN_FUZZ_RUNS ?? 40);
const seed = process.env.KANBAN_FUZZ_SEED === undefined ? 20261122 : Number(process.env.KANBAN_FUZZ_SEED);

const markupish = fc.string({ minLength: 1, maxLength: 40, unit: fc.constantFrom('<', '>', '"', "'", '&', '/', '=', ' ', 'img', 'src', 'x', 'onerror', 'alert(1)', 'b', 'script', ';', '`', '${', '}', 'textarea', 'title') });
const FIELDS = ['title', 'description', 'assignee', 'label', 'updated', 'dueDate', 'priority', 'entryDate', 'entryTitle', 'entryBody', 'asset', 'lane', 'board', 'user', 'knownLabel'] as const;
type Fields = Record<typeof FIELDS[number], string>;

/** Draw a board whose every text is one of `f`, open its card, and list the elements and attributes drawn. */
async function drawn(page: Page, f: Fields): Promise<{ shape: string; text: string }> {
    await page.evaluate((fields) => {
        const w = window as unknown as { __host: { setState(s: unknown): void }; __injected?: boolean };
        w.__injected = false;
        w.__host.setState({
            boardSlug: 'sample-board', assetBaseUri: '',
            config: { name: fields.board, lanes: [fields.lane, 'todo'], users: [fields.user], labels: [fields.knownLabel] },
            cards: [{
                id: 'fuzz', slug: 'fuzz', lane: fields.lane, created: '2026-01-05T10:00:00.000Z', updated: fields.updated, sortOrder: 1,
                title: fields.title, description: fields.description, assignee: fields.assignee, labels: [fields.label], dueDate: fields.dueDate, priority: fields.priority,
                parsedEntries: [{ date: fields.entryDate, title: fields.entryTitle, body: fields.entryBody }], assets: [{ filename: fields.asset, added: fields.updated }],
            }],
        });
    }, f);
    const card = page.locator('.card[data-card-id="fuzz"]');
    await expect(card).toHaveCount(1);
    await card.click({ position: { x: 3, y: 3 } }); // its edge: a title may be blank
    await expect(page.locator('#modal')).toBeVisible();
    // The lists of people and of labels, which the dialog offers under its fields
    await page.locator('#modal-assignee').fill('');
    await expect(page.locator('#assignee-ac-dropdown .autocomplete-option')).toHaveCount(1);
    await page.locator('#modal-label-input').focus();
    await expect(page.locator('#label-ac-dropdown .autocomplete-option')).toHaveCount(1);
    // The list of people closes a moment after its field loses the focus
    await expect(page.locator('#assignee-ac-dropdown')).toBeHidden();
    const result = await page.evaluate(() => ({
        shape: [...document.querySelectorAll('#app *')].map((el) => `${el.tagName.toLowerCase()}[${el.getAttributeNames().sort().join(' ')}]`).join('\n'),
        text: (document.getElementById('app') as HTMLElement).innerText,
    }));
    await page.locator('#modal-cancel').click();
    await expect(page.locator('#modal')).toBeHidden();
    return result;
}

test('card and board text is shown as text, never as an element or an attribute', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/test-webview/provider/kanban.html');
    await expect(page.locator('.lane')).toHaveCount(4);

    const plain = await drawn(page, Object.fromEntries(FIELDS.map((name) => [name, 'x'])) as Fields);
    expect(plain.shape).toContain('span[class title]'); // the assignee's badge: an attribute holds card text

    const samples = fc.sample(fc.record(Object.fromEntries(FIELDS.map((name) => [name, markupish])) as Record<typeof FIELDS[number], fc.Arbitrary<string>>), { numRuns: runs, seed });
    for (const fields of samples) {
        const fuzzed = await drawn(page, fields);
        expect(fuzzed.shape, JSON.stringify(fields)).toBe(plain.shape);
        expect(await page.evaluate(() => (window as unknown as { __injected?: boolean }).__injected), JSON.stringify(fields)).toBeFalsy();
        // The text is there to read, as it was written
        for (const name of ['title', 'label', 'entryBody', 'asset'] as const) {
            expect(fuzzed.text.replace(/\s+/g, ' '), `${name} of ${JSON.stringify(fields)}`).toContain(fields[name].replace(/\s+/g, ' ').trim());
        }
    }
    expect(errors).toEqual([]);
});
