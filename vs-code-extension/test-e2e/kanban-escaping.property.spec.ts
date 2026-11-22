/**
 * Card text comes from markdown files a person, a sync or another program wrote. Whatever a
 * card's title, description, assignee or labels hold, the board must show it as text: it must
 * never become markup in the webview. Checked over random text that looks like HTML.
 *
 * Fixed seed and run count. `KANBAN_FUZZ_RUNS` and `KANBAN_FUZZ_SEED` change them.
 */
import { expect, test } from '@playwright/test';
import fc from 'fast-check';

const runs = Number(process.env.KANBAN_FUZZ_RUNS ?? 40);
const seed = process.env.KANBAN_FUZZ_SEED === undefined ? 20261122 : Number(process.env.KANBAN_FUZZ_SEED);

const markupish = fc.string({ minLength: 1, maxLength: 40, unit: fc.constantFrom('<', '>', '"', "'", '&', '/', '=', ' ', 'img', 'src', 'x', 'onerror', 'alert(1)', 'b', 'script', ';', '`', '${', '}') });

test('card fields are shown as text, never as markup', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/test-webview/kanban.html');
    await expect(page.locator('.lane')).toHaveCount(4);

    const samples = fc.sample(fc.record({ title: markupish, description: markupish, assignee: markupish, label: markupish }), { numRuns: runs, seed });
    for (const fields of samples) {
        await page.evaluate((f) => {
            const host = (window as unknown as { __host: { state: { cards: Array<Record<string, unknown>> }; setState(s: unknown): void } }).__host;
            const state = JSON.parse(JSON.stringify(host.state));
            state.cards = [{ id: 'fuzz', slug: 'fuzz', lane: 'todo', created: '2026-01-05T10:00:00.000Z', updated: '2026-01-05T10:00:00.000Z', sortOrder: 1, title: f.title, description: f.description, assignee: f.assignee, labels: [f.label] }];
            (window as unknown as { __injected?: boolean }).__injected = false;
            host.setState(state);
        }, fields);
        const card = page.locator('.card[data-card-id="fuzz"]');
        await expect(card).toHaveCount(1);
        // No element inside the card that the fields could have introduced
        const tags = await card.evaluate((el) => [...el.querySelectorAll('img, script, iframe, b, svg[onload], [onerror], [onload]')].map((n) => n.outerHTML));
        expect(tags.filter((t) => !t.includes('class=')), JSON.stringify(fields)).toEqual([]);
        expect(await card.innerText(), JSON.stringify(fields)).toContain(fields.title.trim().slice(0, 5));
    }
    expect(errors).toEqual([]);
});
