/**
 * The HTML the extension's own providers give VS Code, for the harness: server.mjs bundles this
 * file with vscode-stub.ts in place of VS Code. The page's script then talks to a fake host.
 */
import { BacklinkPanelProvider } from '../src/BacklinkPanelProvider';
import { IndexService } from '../src/IndexService';
import { KanbanEditorPanel } from '../src/KanbanEditorPanel';
import { KanbanSidebarProvider } from '../src/KanbanSidebarProvider';
import { SafeEditorPanel } from '../src/SafeEditorPanel';
import { SafeLockedViewProvider } from '../src/SafeLockedViewProvider';
import { CalendarPanelProvider } from '../src/CalendarPanelProvider';
import { SearchPanelProvider } from '../src/SearchPanelProvider';
import { TaskPanelProvider } from '../src/TaskPanelProvider';
import { MermaidWebviewManager } from '../src/inline-editor/mermaid/webview-manager';
import { settings, webview, window } from './vscode-stub';

const none = () => ({ dispose() { } });
const extensionUri = { path: '', fsPath: '' } as never;

/** Sample notes. The awkward names are ones a shared notes folder could hold. */
export const NOTES: Record<string, string> = {
    'Garden plan.md': '# Garden plan\n- [[Seeds]] to order\n    - ask [[Supplier contacts]]\n',
    'Seeds.md': '# Seeds\nSee [[Garden plan]] and [[Seeds]].\n',
    'Journal/2026-01-05.md': '# 2026-01-05\n- [[Garden plan]]\n  - [[Seeds]] came\n',
    "Reader's notes & <b>more</b>.md": '# Reader\'s notes & <b>more</b>\n[[Seeds]] <img src=x onerror="window.__injected=1">\n',
    "x&#39;,0);window.__injected=1;(&#39;.md": '[[Seeds]]\n',
    '日記.md': '- [[記]]\n    - [[Seeds]]\n',
    '日本.md': '- [[録]]\n    - [[Seeds]]\n',
};

async function backlinks(query: URLSearchParams): Promise<string> {
    settings.backlinkGroupByChain = query.get('grouped') === '1';
    settings.backlinkWrapContext = query.get('wrap') === '1';
    const index = new IndexService(':memory:');
    await index.initInMemory();
    for (const [path, text] of Object.entries(NOTES)) { index.indexFileContent(path, path.split('/').at(-1)!, text, 1); }
    const provider = new BacklinkPanelProvider(index, { path: '/notes', fsPath: '/notes' } as never, undefined, extensionUri);
    const page = query.get('page') ?? 'Seeds';
    if (page === 'Nothing links here') { provider.showForName(page); } else { provider.showForPage(index.getPageByPath(`${page}.md`)!.id, page); }
    await new Promise((resolve) => setTimeout(resolve, 10));
    index.close();
    return webview.html;
}

/**
 * What the extension's context gives a panel view. The tasks view reads its saved filters from
 * the workspace state: `?groupBy=priority&showTodoOnly=0&waitingOnly=1` stand for saved ones.
 */
function context(query: URLSearchParams) {
    const saved: Record<string, unknown> = {};
    if (query.has('groupBy')) { saved['as-notes.taskFilter.groupBy'] = query.get('groupBy'); }
    if (query.has('showTodoOnly')) { saved['as-notes.taskFilter.showTodoOnly'] = query.get('showTodoOnly') === '1'; }
    if (query.has('waitingOnly')) { saved['as-notes.taskFilter.waitingOnly'] = query.get('waitingOnly') === '1'; }
    return { extensionUri, workspaceState: { get: (key: string, fallback: unknown) => saved[key] ?? fallback, update: async () => undefined } } as never;
}

/** An index that is not open: the fake host sends the view its sample data. */
const closedIndex = { isOpen: false } as never;

const view = () => ({ webview, onDidChangeVisibility: none, onDidDispose: none, visible: true }) as never;

export async function render(name: string, query: URLSearchParams): Promise<string | null> {
    webview.html = '';
    if (name === 'backlinks') { return backlinks(query); }
    if (name === 'kanban-sidebar') {
        new KanbanSidebarProvider({ extensionUri } as never, { onDidChange: none, getAll: () => [], currentBoard: '' } as never, { onDidChange: none, get: () => ({ lanes: [] }), listBoardsWithNames: async () => [] } as never).resolveWebviewView(view(), {} as never, {} as never);
    } else if (name === 'kanban') {
        const store = { kanbanRootUri: extensionUri, onDidChange: none, getAll: () => [], currentBoard: '', reload: async () => undefined };
        KanbanEditorPanel.revive(window.createWebviewPanel() as never, extensionUri, store as never, { onDidChange: none, get: () => ({ name: '', lanes: [] }), reload: async () => undefined } as never);
    } else if (name === 'safe-locked') {
        new SafeLockedViewProvider(extensionUri, { getSafePath: () => undefined, getKeyFilePath: () => undefined } as never, () => true).resolveWebviewView(view());
    } else if (name === 'safe') {
        SafeEditorPanel.open(`entry-${Math.random()}`, { isUnlocked: false, onDidChangeState: none } as never, {} as never, {} as never, extensionUri);
    } else if (name === 'tasks') {
        new TaskPanelProvider(context(query), closedIndex).resolveWebviewView(view(), {} as never, {} as never);
    } else if (name === 'search') {
        new SearchPanelProvider(context(query), closedIndex).resolveWebviewView(view(), {} as never, {} as never);
    } else if (name === 'calendar') {
        new CalendarPanelProvider(context(query)).resolveWebviewView(view(), {} as never, {} as never);
    } else if (name === 'mermaid') {
        return new MermaidWebviewManager().getWebviewContent(webview as never, extensionUri);
    } else {
        return null;
    }
    return webview.html;
}
