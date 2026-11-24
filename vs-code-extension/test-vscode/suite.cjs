/*
 * The smoke tests, run inside VS Code's extension host by test-vscode/run.mjs. Plain
 * node:assert and a small runner: each test is a function, run in order, and the first
 * failure fails the run with its message.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const notes = process.env.AS_NOTES_SMOKE_NOTES;
const uri = (name) => vscode.Uri.file(path.join(notes, name));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, check, ms = 20000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await check()) return;
        await sleep(200);
    }
    throw new Error(`timed out waiting for ${what}`);
}

/** The page names wikilink completion offers after typing `[[` in a scratch note. */
async function completionLabels() {
    const doc = await vscode.workspace.openTextDocument(uri('Garden plan.md'));
    await vscode.window.showTextDocument(doc);
    const line = doc.lineCount;
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(line, 0), '\n[[');
    await vscode.workspace.applyEdit(edit);
    const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(line + 1, 2), '[');
    const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
    await vscode.commands.executeCommand('workbench.action.files.revert');
    return labels;
}

const tests = [
    ['activates on a folder with .asnotes and writes its index', async () => {
        const ext = vscode.extensions.getExtension('appsoftwareltd.as-notes');
        assert.ok(ext, 'the extension is installed');
        await ext.activate();
        await until('.asnotes/index.db', () => fs.existsSync(path.join(notes, '.asnotes', 'index.db')));
    }],
    ['registers its commands', async () => {
        const commands = await vscode.commands.getCommands(true);
        for (const id of ['as-notes.rebuildIndex', 'as-notes.openDailyJournal', 'as-notes.openKanbanBoard', 'as-notes.navigateToPage']) {
            assert.ok(commands.includes(id), `${id} is registered`);
        }
    }],
    ['offers existing pages and aliases in wikilink completion', async () => {
        await until('completion lists the pages', async () => {
            const labels = await completionLabels();
            return labels.some((l) => l.includes('Seed catalogue')) && labels.some((l) => l.includes('Seed list'));
        });
    }],
    ['indexes a file created through VS Code', async () => {
        const edit = new vscode.WorkspaceEdit();
        edit.createFile(uri('Harvest log.md'), { contents: Buffer.from('# Harvest log\n') });
        await vscode.workspace.applyEdit(edit);
        await until('completion lists Harvest log', async () => (await completionLabels()).some((l) => l.includes('Harvest log')));
    }],
    ['drops a file deleted through VS Code from completion', async () => {
        const edit = new vscode.WorkspaceEdit();
        edit.deleteFile(uri('Harvest log.md'));
        await vscode.workspace.applyEdit(edit);
        await until('completion drops Harvest log', async () => !(await completionLabels()).some((l) => l.includes('Harvest log')));
    }],
    ['rebuilds the index on command', async () => {
        await vscode.commands.executeCommand('as-notes.rebuildIndex');
        await until('completion still lists the pages', async () => (await completionLabels()).some((l) => l.includes('Seed catalogue')));
    }],
];

/**
 * Known bug, pinned: a file deleted within the 500 ms edit debounce comes back in the index
 * (spec/live-index, bugs/EditThenDelete.cfg). Run last; it passes while the bug is there and
 * fails once it is fixed, like it.fails.
 */
const knownBugs = [
    ['KNOWN BUG: a file edited then deleted within 500 ms comes back in completion', async () => {
        const target = uri('Short lived.md');
        const create = new vscode.WorkspaceEdit();
        create.createFile(target, { contents: Buffer.from('# Short lived\n') });
        await vscode.workspace.applyEdit(create);
        await until('completion lists Short lived', async () => (await completionLabels()).some((l) => l.includes('Short lived')));
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
        const type = new vscode.WorkspaceEdit();
        type.insert(target, new vscode.Position(1, 0), 'A line typed just before deleting.\n');
        await vscode.workspace.applyEdit(type);
        const remove = new vscode.WorkspaceEdit();
        remove.deleteFile(target);
        await vscode.workspace.applyEdit(remove);
        await sleep(1500);
        assert.ok(!fs.existsSync(target.fsPath), 'the file is gone from disk');
        // The completion list is cached: another file's arrival makes it read the index again
        const other = new vscode.WorkspaceEdit();
        other.createFile(uri('Later note.md'), { contents: Buffer.from('# Later note\n') });
        await vscode.workspace.applyEdit(other);
        await until('completion lists Later note', async () => (await completionLabels()).some((l) => l.includes('Later note')));
        const labels = await completionLabels();
        assert.ok(labels.some((l) => l.includes('Short lived')), 'the deleted page is still offered (the bug)');
    }],
];

exports.run = async function run() {
    const results = [];
    for (const [name, test] of [...tests, ...knownBugs]) {
        try {
            await test();
            results.push({ name });
        } catch (err) {
            results.push({ name, error: String((err && err.message) || err) });
        }
    }
    fs.writeFileSync(process.env.AS_NOTES_SMOKE_RESULTS, JSON.stringify(results));
    if (results.some((r) => r.error)) throw new Error('smoke tests failed');
};
