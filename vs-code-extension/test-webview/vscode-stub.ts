/** The little of the VS Code API that the webview providers use to build their HTML, for render-providers.ts. */
export class EventEmitter { event = () => ({ dispose() { } }); fire() { } dispose() { } }
export class ThemeIcon { constructor(readonly id: string) { } }
export const ColorThemeKind = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
export const ViewColumn = { One: 1, Active: -1, Beside: -2 };
const uri = (path: string) => ({ fsPath: path, path, toString: () => path });
export const Uri = { file: uri, parse: uri, joinPath: (base: { path: string }, ...rest: string[]) => uri([base.path, ...rest].join('/')) };
export const webview = {
    html: '',
    options: {},
    cspSource: "'self'",
    /** dist/webview is served at the same path. */
    asWebviewUri: (u: { path: string }) => u.path,
    onDidReceiveMessage: () => ({ dispose() { } }),
    postMessage: async () => true,
};
export class RelativePattern { constructor(readonly base: unknown, readonly pattern: string) { } }
const never = () => ({ dispose() { } });
export const workspace = {
    getConfiguration: () => ({ get: (name: string, fallback: unknown) => settings[name] ?? fallback }),
    fs: { stat: async () => ({}) },
    workspaceFolders: undefined,
    /** A watcher that never reports a change: the harness has no files. */
    createFileSystemWatcher: () => ({ onDidChange: never, onDidCreate: never, onDidDelete: never, dispose() { } }),
};
export const settings: Record<string, unknown> = {};
export const window = {
    activeTextEditor: undefined,
    createWebviewPanel: () => ({ webview, reveal() { }, dispose() { }, onDidDispose: () => ({ dispose() { } }) }),
};
export const commands = { executeCommand: async () => undefined };
export const env = { machineId: 'harness' };
