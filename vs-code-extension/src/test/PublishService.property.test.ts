import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Publishing from the editor. The converter is started as a process with its arguments in a
 * list, never as a line typed into a shell, so no name of a notes folder or of a config file can
 * add a command. And publish configs: a config saved for an input folder is found again
 * whatever the folder is called, each input folder has a config file of its own, and no config
 * is written over without the person saying so.
 *
 * Fixed seed and run count. `PUBLISH_FUZZ_RUNS` and `PUBLISH_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.PUBLISH_FUZZ_SEED;
    return { numRuns: Number(process.env.PUBLISH_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

const ui = vi.hoisted(() => ({
    tasks: [] as { name: string; execution: unknown }[],
    terminals: 0,
    /** Answers to quick picks and input boxes, in the order they are asked for. */
    answers: [] as unknown[],
    /** The button pressed in a warning that asks: its title, or undefined to dismiss it. */
    confirm: undefined as string | undefined,
    warnings: [] as string[],
    infos: [] as string[],
    workspaceRoot: '',
}));

vi.mock('vscode', () => {
    class ProcessExecution {
        constructor(public process: string, public args: string[], public options?: { cwd?: string }) { }
    }
    class ShellExecution {
        constructor(public commandLine: string) { }
    }
    class Task {
        constructor(public definition: unknown, public scope: unknown, public name: string, public source: string, public execution: unknown) { }
    }
    const next = async () => ui.answers.shift();
    return {
        ProcessExecution,
        ShellExecution,
        Task,
        TaskScope: { Workspace: 2 },
        TaskRevealKind: { Always: 1 },
        TaskPanelKind: { Dedicated: 2 },
        Uri: { file: (fsPath: string) => ({ fsPath }) },
        extensions: { getExtension: () => ({ extensionPath: '/opt/sample extension' }) },
        tasks: { executeTask: async (task: { name: string; execution: unknown }) => void ui.tasks.push(task) },
        workspace: { get workspaceFolders() { return [{ uri: { fsPath: ui.workspaceRoot } }]; } },
        window: {
            createTerminal: () => { ui.terminals++; return { show() { }, sendText() { } }; },
            showQuickPick: next,
            showInputBox: next,
            showOpenDialog: next,
            showInformationMessage: (text: string) => void ui.infos.push(text),
            showErrorMessage: (text: string) => void ui.infos.push(text),
            showWarningMessage: async (text: string) => { ui.warnings.push(text); return ui.confirm; },
        },
    };
});

import * as vscode from 'vscode';
import { configFilenameForInputDir, configurePublish, isPublishConfigFilename, publishToHtml } from '../PublishService.js';

let base: string;
let count = 0;

beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-publish-'));
    ui.workspaceRoot = base;
});
afterAll(() => { fs.rmSync(base, { recursive: true, force: true }); });
beforeEach(() => {
    ui.tasks.length = 0;
    ui.terminals = 0;
    ui.answers.length = 0;
    ui.warnings.length = 0;
    ui.infos.length = 0;
    ui.confirm = undefined;
});

function notesRootNamed(name: string): string {
    const root = path.join(base, `${count++}`, name);
    fs.mkdirSync(root, { recursive: true });
    return root;
}

/** The answers that take the wizard to its end for the input folder `inputDir` under `root`. */
function wizardAnswers(root: string, inputDir: string): unknown[] {
    return [
        { label: 'github' },
        inputDir ? { value: 'pick' } : { value: 'root' },
        ...(inputDir ? [[{ fsPath: path.join(root, inputDir) }]] : []),
        { value: 'default' },
        '',
        { value: true },
        { value: true },
        { label: 'docs' },
        { label: 'default' },
        '',
    ];
}

/** Characters a shell would act on. None of them may matter. */
const hostile = fc.constantFrom('R&D', 'Notes(2026)', 'a b', '$(touch x)', '`id`', 'a;b', "it's", 'a"b', 'a|b', '%PATH%', '$HOME', 'x > y', 'plain');

describe('publishing', () => {
    it('starts the converter as a process, with each path one argument as it is', async () => {
        await fc.assert(
            fc.asyncProperty(hostile, hostile, async (rootName, configPart) => {
                ui.tasks.length = 0;
                const root = notesRootNamed(rootName);
                const configName = `asnotes-publish.${configPart}.json`;
                fs.writeFileSync(path.join(root, configName), JSON.stringify({ inputDir: './x', outputDir: './out' }));
                ui.answers.push({ value: configName });

                await publishToHtml(root);

                expect(ui.terminals).toBe(0);
                expect(ui.tasks).toHaveLength(1);
                const execution = ui.tasks[0]!.execution as { process: string; args: string[] };
                expect(execution).toBeInstanceOf(vscode.ProcessExecution);
                expect(execution.process).toBe('node');
                expect(execution.args).toEqual([
                    path.join('/opt/sample extension', 'dist', 'convert.js'),
                    '--config',
                    path.join(root, configName),
                ]);
            }),
            fuzz(100),
        );
    });

    it('finds again the config it saves for any input folder', () => {
        const folderName = fc.oneof(
            fc.constantFrom('v1.2', 'docs', 'my notes', 'a.b.c', 'blog', '2026'),
            fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !/[\\/\0]/.test(s) && s.trim() === s && !/^\.+$/.test(s)),
        );
        fc.assert(
            fc.property(fc.array(folderName, { minLength: 1, maxLength: 3 }), (parts) => {
                const root = notesRootNamed('notes');
                const filename = configFilenameForInputDir(root, `./${parts.join('/')}`);
                expect(isPublishConfigFilename(filename)).toBe(true);
                expect(path.basename(filename)).toBe(filename);
            }),
            fuzz(300),
        );
    });

    it('gives two input folders with one name a config file each', () => {
        const root = notesRootNamed('notes');
        const first = configFilenameForInputDir(root, './docs/guide');
        fs.writeFileSync(path.join(root, first), JSON.stringify({ inputDir: './docs/guide' }));

        const second = configFilenameForInputDir(root, './blog/guide');
        expect(second).not.toBe(first);
        expect(isPublishConfigFilename(second)).toBe(true);
        fs.writeFileSync(path.join(root, second), JSON.stringify({ inputDir: './blog/guide' }));

        // Each folder gets its own file back, and a third gets a third.
        expect(configFilenameForInputDir(root, './docs/guide')).toBe(first);
        expect(configFilenameForInputDir(root, './blog/guide')).toBe(second);
        const third = configFilenameForInputDir(root, './blog-guide');
        expect([first, second]).not.toContain(third);
    });

    it('does not see other files as publish configs', () => {
        for (const name of ['asnotes-publish.json', 'ASNOTES-PUBLISH.JSON', 'asnotes-publish.docs.json', 'asnotes-publish.v1.2.json']) {
            expect(isPublishConfigFilename(name), name).toBe(true);
        }
        for (const name of ['asnotes-publish', 'asnotes-publishx.json', 'asnotes-publish.json.bak', 'my-asnotes-publish.json', 'asnotes-publish.themes.docs']) {
            expect(isPublishConfigFilename(name), name).toBe(false);
        }
    });

    it('asks before "Create new" replaces the config of a folder that has one, and keeps it on No', async () => {
        const root = notesRootNamed('notes');
        fs.mkdirSync(path.join(root, 'docs'));
        const existing = JSON.stringify({ inputDir: './docs', siteTitle: 'Kept', outputDir: './elsewhere' });
        fs.writeFileSync(path.join(root, 'asnotes-publish.docs.json'), existing);

        ui.answers.push({ value: '__create__' }, ...wizardAnswers(root, 'docs'));
        await configurePublish(root);

        expect(ui.warnings).toEqual(['A publish configuration for this input folder already exists: asnotes-publish.docs.json. Replace it?']);
        expect(fs.readFileSync(path.join(root, 'asnotes-publish.docs.json'), 'utf-8')).toBe(existing);
        expect(fs.readdirSync(root).filter(isPublishConfigFilename)).toEqual(['asnotes-publish.docs.json']);
    });

    it('replaces the config when the person says so', async () => {
        const root = notesRootNamed('notes');
        fs.mkdirSync(path.join(root, 'docs'));
        fs.writeFileSync(path.join(root, 'asnotes-publish.docs.json'), JSON.stringify({ inputDir: './docs', siteTitle: 'Old' }));

        ui.confirm = 'Replace';
        ui.answers.push({ value: '__create__' }, ...wizardAnswers(root, 'docs'));
        await configurePublish(root);

        const saved = JSON.parse(fs.readFileSync(path.join(root, 'asnotes-publish.docs.json'), 'utf-8'));
        expect(saved.siteTitle).toBe('');
        expect(saved.inputDir).toBe('./docs');
    });

    it('asks before the first config replaces a file that could not be read as one', async () => {
        const root = notesRootNamed('notes');
        fs.writeFileSync(path.join(root, 'asnotes-publish.json'), '{ "siteTitle": "Half written",');

        ui.answers.push(...wizardAnswers(root, ''));
        await publishToHtml(root);

        expect(ui.warnings).toHaveLength(1);
        expect(fs.readFileSync(path.join(root, 'asnotes-publish.json'), 'utf-8')).toBe('{ "siteTitle": "Half written",');
        expect(ui.tasks).toHaveLength(0);
    });

    it('moves an edited config to a file of its own when its input folder changes to a name that is taken', async () => {
        const root = notesRootNamed('notes');
        fs.mkdirSync(path.join(root, 'docs', 'guide'), { recursive: true });
        fs.mkdirSync(path.join(root, 'blog', 'guide'), { recursive: true });
        const other = JSON.stringify({ inputDir: './docs/guide', siteTitle: 'Docs' });
        fs.writeFileSync(path.join(root, 'asnotes-publish.guide.json'), other);
        fs.writeFileSync(path.join(root, 'asnotes-publish.json'), JSON.stringify({ inputDir: '', siteTitle: 'Root' }));

        ui.answers.push({ value: 'asnotes-publish.json' }, ...wizardAnswers(root, 'blog/guide'));
        await configurePublish(root);

        expect(fs.readFileSync(path.join(root, 'asnotes-publish.guide.json'), 'utf-8')).toBe(other);
        expect(fs.existsSync(path.join(root, 'asnotes-publish.json'))).toBe(false);
        const moved = fs.readdirSync(root).filter(isPublishConfigFilename).filter((f) => f !== 'asnotes-publish.guide.json');
        expect(moved).toHaveLength(1);
        expect(JSON.parse(fs.readFileSync(path.join(root, moved[0]!), 'utf-8')).inputDir).toBe('./blog/guide');
    });
});
