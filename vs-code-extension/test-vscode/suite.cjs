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

/** Completion lists what the index holds only after something refreshes it: create a file. */
let refreshes = 0;
async function refreshedLabels() {
    const name = `Refresh ${++refreshes}`;
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(uri(`${name}.md`), { contents: Buffer.from(`# ${name}\n`) });
    await vscode.workspace.applyEdit(edit);
    await until(`completion lists ${name}`, async () => (await completionLabels()).some((l) => l.includes(name)));
    return completionLabels();
}

async function createNote(name) {
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(uri(`${name}.md`), { contents: Buffer.from(`# ${name}\n`) });
    await vscode.workspace.applyEdit(edit);
    await until(`completion lists ${name}`, async () => (await completionLabels()).some((l) => l.includes(name)));
    const doc = await vscode.workspace.openTextDocument(uri(`${name}.md`));
    await vscode.window.showTextDocument(doc);
    return doc;
}

async function type(...changes) {
    const edit = new vscode.WorkspaceEdit();
    for (const [target, text] of changes) edit.insert(target, new vscode.Position(1, 0), text);
    await vscode.workspace.applyEdit(edit);
}

// The order of events the model in spec/live-index checks, in a real VS Code
tests.push(
    ['a file edited then deleted within 500 ms does not come back', async () => {
        const doc = await createNote('Short lived');
        await type([doc.uri, 'A line typed just before deleting.\n']);
        const remove = new vscode.WorkspaceEdit();
        remove.deleteFile(doc.uri);
        await vscode.workspace.applyEdit(remove);
        await sleep(1500);
        assert.ok(!fs.existsSync(doc.uri.fsPath), 'the file is gone from disk');
        assert.ok(!(await refreshedLabels()).some((l) => l.includes('Short lived')), 'the deleted page is not offered');
    }],
    ['a file edited then renamed within 500 ms keeps only its new name, and its unsaved text', async () => {
        const doc = await createNote('First name');
        await type([doc.uri, '[[Link typed before rename]]\n']);
        const rename = new vscode.WorkspaceEdit();
        rename.renameFile(doc.uri, uri('Second name.md'));
        await vscode.workspace.applyEdit(rename);
        await sleep(1500);
        const labels = await refreshedLabels();
        assert.ok(labels.some((l) => l.includes('Second name')), 'the new name is offered');
        assert.ok(!labels.some((l) => l.includes('First name')), 'the old name is not offered');
        assert.ok(labels.some((l) => l.includes('Link typed before rename')), 'the link typed before the rename is offered');
    }],
    ['two files edited together are both indexed', async () => {
        const one = await createNote('Edited one');
        const two = await createNote('Edited two');
        await type([one.uri, '[[Typed in one]]\n'], [two.uri, '[[Typed in two]]\n']);
        await sleep(1500);
        const labels = await refreshedLabels();
        assert.ok(labels.some((l) => l.includes('Typed in two')), 'the link in the second file is offered');
        assert.ok(labels.some((l) => l.includes('Typed in one')), 'the link in the first file is offered');
    }],
    ['an ignored file stays out of the index while it is edited', async () => {
        fs.mkdirSync(path.join(notes, 'Ignored'));
        fs.writeFileSync(path.join(notes, 'Ignored', 'Secret draft.md'), '# Secret draft\n');
        const doc = await vscode.workspace.openTextDocument(uri('Ignored/Secret draft.md'));
        await vscode.window.showTextDocument(doc);
        await type([doc.uri, '[[Link in an ignored file]]\n- [ ] a task\n']);
        vscode.window.activeTextEditor.selection = new vscode.Selection(2, 0, 2, 0);
        await vscode.commands.executeCommand('as-notes.toggleTodo');
        await sleep(1500);
        assert.ok(!(await refreshedLabels()).some((l) => l.includes('Link in an ignored file')), 'the link is not offered');
    }],
    ['text discarded without saving leaves the index', async () => {
        const doc = await createNote('Discarded edits');
        await vscode.window.showTextDocument(doc);
        await type([doc.uri, '[[Never saved]]\n']);
        await sleep(1500);
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        await sleep(1500);
        assert.ok(!(await refreshedLabels()).some((l) => l.includes('Never saved')), 'the discarded link is not offered');
    }],
);

// Following a link to a note the index does not hold once wrote an empty file over it
tests.push(
    ['following a link to a note the index does not hold opens it, with its text', async () => {
        // New pages are made in the notes folder (as-notes.notesFolder, "notes"). An encrypted
        // note there is never indexed, so the link finds no page and goes to make one.
        const kept = path.join(notes, 'notes', 'Kept.enc.md');
        const text = 'Text that must stay as it is.\n';
        fs.mkdirSync(path.dirname(kept), { recursive: true });
        fs.writeFileSync(kept, text);
        fs.mkdirSync(path.join(notes, 'Day notes'), { recursive: true });
        fs.writeFileSync(path.join(notes, 'Day notes', 'Day.md'), 'See [[Kept.enc]] for the rest.\n');
        const doc = await vscode.workspace.openTextDocument(uri('Day notes/Day.md'));
        const editor = await vscode.window.showTextDocument(doc);
        editor.selection = new vscode.Selection(0, 8, 0, 8);
        await vscode.commands.executeCommand('as-notes.navigateToPage');
        await until('the linked note to open', () => vscode.window.activeTextEditor?.document.uri.fsPath === kept);
        assert.equal(fs.readFileSync(kept, 'utf8'), text, 'its text is unchanged on disk');
        assert.equal(vscode.window.activeTextEditor.document.getText(), text, 'and in the editor');
        assert.ok(!fs.existsSync(path.join(notes, 'Day notes', 'Kept.enc.md')), 'no second note was made beside the note with the link');
    }],
    ['following a link to a page that does not exist creates it', async () => {
        const doc = await vscode.workspace.openTextDocument(uri('Day notes/Day.md'));
        const editor = await vscode.window.showTextDocument(doc);
        const edit = new vscode.WorkspaceEdit();
        edit.insert(doc.uri, new vscode.Position(1, 0), 'And [[Brand new page]].\n');
        await vscode.workspace.applyEdit(edit);
        editor.selection = new vscode.Selection(1, 8, 1, 8);
        await vscode.commands.executeCommand('as-notes.navigateToPage');
        await until('the new page to open', () => vscode.window.activeTextEditor?.document.uri.fsPath.endsWith('Brand new page.md'));
        assert.ok(fs.existsSync(vscode.window.activeTextEditor.document.uri.fsPath), 'the new page is on disk');
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand('workbench.action.files.save');
    }],
);

// Publishing starts the converter as a task. Nothing else runs that for real: the unit tests
// check how the task is built, not that VS Code starts it.
tests.push(
    ['publishes a site from a saved config, from folders a shell would misread', async () => {
        const input = path.join(notes, 'R&D (plans)');
        fs.mkdirSync(input);
        fs.writeFileSync(path.join(input, 'Published page.md'), '---\npublic: true\n---\n# Published page\n\nWritten by the smoke test.\n');
        fs.writeFileSync(path.join(input, 'Private page.md'), '---\npublic: false\n---\n# Private page\n\nNot for the site.\n');
        const output = path.join(notes, 'site out');
        fs.writeFileSync(path.join(notes, 'asnotes-publish.json'), JSON.stringify({ inputDir: './R&D (plans)', outputDir: './site out' }));

        // The command asks which config to publish: take the first, which is the only one
        const asked = vscode.commands.executeCommand('as-notes.publishToHtml');
        await until('the published site', async () => {
            await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
            return fs.existsSync(path.join(output, 'published-page.html'));
        }, 30000);
        await asked;
        assert.ok(fs.existsSync(path.join(output, 'index.html')), 'the home page is written');
        assert.ok(!fs.readdirSync(output).some((name) => name.includes('private')), 'the private page is not published');
        assert.ok(fs.existsSync(path.join(input, 'Private page.md')), 'the notes are untouched');
    }],
);

// The files AS Notes keeps for coding agents. The unit tests cover the text and the writing;
// these check that a load writes them, that the index leaves them alone, and that the setting
// and the command reach them.
tests.push(
    ['a load writes the instructions for coding agents', async () => {
        const read = (...parts) => fs.readFileSync(path.join(notes, ...parts), 'utf8');
        await until('AGENTS.md', () => fs.existsSync(path.join(notes, 'AGENTS.md')));
        const agents = read('AGENTS.md');
        assert.ok(agents.startsWith('<!-- BEGIN AS NOTES'), 'AGENTS.md opens with the section');
        assert.ok(agents.includes('"as-notes.agentInstructions"'), 'its comment names the setting that turns it off');
        assert.ok(agents.includes('.asnotes/as-notes-format.md'), 'it points at the detailed document');
        assert.ok(agents.trimEnd().endsWith('<!-- END AS NOTES -->'), 'and ends with the end marker');
        assert.ok(read('CLAUDE.md').split('\n').includes('@AGENTS.md'), 'CLAUDE.md imports it');
        const format = read('.asnotes', 'as-notes-format.md');
        assert.ok(format.includes('# AS Notes Format'), 'the detailed document is the shipped one');
        assert.ok(!format.startsWith('---'), 'without the docs page front matter');
    }],
    ['the instruction files are not notes: the index does not offer them', async () => {
        const labels = await refreshedLabels();
        assert.ok(!labels.some((l) => l === 'AGENTS' || l === 'CLAUDE'), 'neither file is offered as a page');
        assert.ok(!labels.some((l) => l.includes('as-notes-format')), 'nor the detailed document');
    }],
    ['the remove command takes the sections out, keeps a person\'s text and turns the setting off', async () => {
        const file = path.join(notes, 'AGENTS.md');
        fs.writeFileSync(file, `My own rule.\n\n${fs.readFileSync(file, 'utf8')}`);
        await vscode.commands.executeCommand('as-notes.removeAgentInstructions');
        assert.equal(fs.readFileSync(file, 'utf8'), 'My own rule.\n', 'AGENTS.md holds the person\'s text alone');
        assert.ok(!fs.existsSync(path.join(notes, 'CLAUDE.md')), 'CLAUDE.md, which held only the import, is gone');
        assert.ok(!fs.existsSync(path.join(notes, '.asnotes', 'as-notes-format.md')), 'the detailed document is gone');
        const setting = vscode.workspace.getConfiguration('as-notes').inspect('agentInstructions');
        assert.equal(setting.workspaceValue, false, 'the setting is off for this workspace');
    }],
    ['with the setting off, nothing is written back', async () => {
        // Turning it off for every workspace as well makes the extension look at the setting again
        await vscode.workspace.getConfiguration('as-notes').update('agentInstructions', false, vscode.ConfigurationTarget.Global);
        await sleep(1500);
        assert.equal(fs.readFileSync(path.join(notes, 'AGENTS.md'), 'utf8'), 'My own rule.\n', 'AGENTS.md is as the person left it');
        assert.ok(!fs.existsSync(path.join(notes, 'CLAUDE.md')), 'CLAUDE.md is not written');
        assert.ok(!fs.existsSync(path.join(notes, '.asnotes', 'as-notes-format.md')), 'nor the detailed document');
    }],
    ['turning the setting on writes them again, below the person\'s text', async () => {
        const file = path.join(notes, 'AGENTS.md');
        await vscode.workspace.getConfiguration('as-notes').update('agentInstructions', true, vscode.ConfigurationTarget.Workspace);
        await until('the section to return', () => fs.readFileSync(file, 'utf8').includes('<!-- BEGIN AS NOTES'));
        assert.ok(fs.readFileSync(file, 'utf8').startsWith('My own rule.\n\n<!-- BEGIN AS NOTES'), 'the section follows the person\'s text');
        assert.ok(fs.existsSync(path.join(notes, 'CLAUDE.md')), 'CLAUDE.md is back');
        assert.ok(fs.existsSync(path.join(notes, '.asnotes', 'as-notes-format.md')), 'and the detailed document');
    }],
);

exports.run = async function run() {
    const results = [];
    for (const [name, test] of tests) {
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
