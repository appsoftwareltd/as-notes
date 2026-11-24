/** The hidden view that draws Mermaid diagrams for the editor, with the Mermaid the build bundles. */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

type Answer = { svg?: string; error?: string; requestId?: string; ready?: boolean };
const DIAGRAMS: Record<string, string> = {
    flowchart: 'flowchart TD\n  A[Seeds] --> B{Dry?}\n  B -->|yes| C[Water]',
    sequence: 'sequenceDiagram\n  Reader->>Library: ask\n  Library-->>Reader: lend',
    class: 'classDiagram\n  Plant <|-- Tree\n  Plant : +grow()',
    state: 'stateDiagram-v2\n  [*] --> Open\n  Open --> [*]',
    er: 'erDiagram\n  GARDEN ||--o{ BED : has',
    gantt: 'gantt\n  dateFormat YYYY-MM-DD\n  section Plan\n  Dig :a1, 2026-01-05, 3d',
    pie: 'pie\n  "Seeds" : 3\n  "Bulbs" : 2',
    mindmap: 'mindmap\n  root((Garden))\n    Beds\n    Paths',
    git: 'gitGraph\n  commit\n  branch spare\n  commit',
    journey: 'journey\n  title A day\n  section Morning\n    Water: 5: Reader',
};

test('draws every kind of diagram as a picture the editor can show', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/test-webview/provider/mermaid.html');
    const answers = () => page.evaluate(() => (window as unknown as { __sent: Answer[] }).__sent);
    await expect.poll(async () => (await answers()).some((a) => a.ready)).toBe(true);
    for (const [requestId, source] of Object.entries(DIAGRAMS)) {
        for (const darkMode of [false, true]) {
            const id = `${requestId}-${darkMode}`;
            await page.evaluate((data) => window.postMessage(data, '*'), { requestId: id, source, darkMode });
            await expect.poll(async () => (await answers()).some((a) => a.requestId === id), { message: id, timeout: 15_000 }).toBe(true);
            const answer = (await answers()).find((a) => a.requestId === id)!;
            expect(answer.error, id).toBeUndefined();
            // The editor shows it as an image
            const width = await page.evaluate((svg) => new Promise<number>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img.naturalWidth);
                img.onerror = () => reject(new Error('not an image'));
                img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
            }), answer.svg!);
            expect(width, id).toBeGreaterThan(0);
        }
    }
    await page.evaluate(() => window.postMessage({ requestId: 'bad', source: 'flowchart TD\n  A --' }, '*'));
    await expect.poll(async () => (await answers()).find((a) => a.requestId === 'bad')?.error).toBeTruthy();
    expect(errors).toEqual([]);
});

test('the bundled Mermaid is the installed one', () => {
    const { version } = JSON.parse(readFileSync('node_modules/mermaid/package.json', 'utf-8'));
    expect(readFileSync('dist/webview/mermaid.js', 'utf-8')).toContain(`"${version}"`);
});

test('the published pages load the same Mermaid version', () => {
    const { version } = JSON.parse(readFileSync('node_modules/mermaid/package.json', 'utf-8'));
    const linked = [...readFileSync('../publish/src/convert.ts', 'utf-8').matchAll(/npm\/mermaid@([\d.]+)\//g)].map((m) => m[1]);
    expect(new Set(linked)).toEqual(new Set([version]));
});
