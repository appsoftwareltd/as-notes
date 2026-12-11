# AS Notes settings, troubleshooting and shortcuts

## Settings

| Setting | Default | Description |
|---|---|---|
| `as-notes.periodicScanInterval` | `300` | Background scan interval (seconds). `0` disables. Min: `30`. |
| `as-notes.rootDirectory` | *(empty)* | Subfolder of the workspace that holds the notes (`.asnotes/`, journals, templates). Empty = the workspace folder. Reload after changing. |
| `as-notes.journalFolder` | `journals` | Journal folder, relative to the notes root. |
| `as-notes.notesFolder` | `notes` | Where a new note goes when a link to a missing page is followed, and for **AS Notes: Create Note**. |
| `as-notes.createNotesInCurrentDirectory` | `false` | Put such a new note beside the note that links to it instead. |
| `as-notes.templateFolder` | `templates` | Templates folder. |
| `as-notes.licenceKey` | *(empty)* | Pro licence key. Machine-scoped. |
| `as-notes.assetPath` | `assets` | Folder for dropped/pasted files. |
| `as-notes.enableLogging` | `false` | Diagnostic logging to `.asnotes/logs/`. Requires reload. Also: `AS_NOTES_DEBUG=1`. |
| `as-notes.wikilinkColour` | *(empty)* | Hex wikilink colour (e.g. `#3794ff`). Empty = theme default. |
| `as-notes.backlinkGroupByChain` | `false` | Backlinks: group by chain (`true`) or flat by page (`false`). |
| `as-notes.backlinkWrapContext` | `false` | Backlinks: wrap context (`true`) or compact (`false`). |
| `as-notes.outlinerMode` | `false` | Outliner Mode. Window-scoped. |
| `as-notes.outlinerIndentSize` | `2` | Spaces for each outline level. |
| `as-notes.inlineEditor.enabled` | `true` | Inline markdown rendering. Also **AS Notes: Toggle Inline Editor**. |
| `as-notes.kanbanAssetSizeWarningMB` | `10` | Kanban attachment size warning (MB). `0` disables. |
| `as-notes.agentInstructions` | `true` | Keep instructions for coding agents in the workspace: a managed section in `AGENTS.md`, an import of it in `CLAUDE.md`, and `.asnotes/as-notes-format.md`. Checked on every load. `false` stops it, for one workspace or all. |

---

## Troubleshooting Checklist

When a user reports a problem, work through these checks in order:

1. **Is the workspace initialised?** Check for `.asnotes/` directory. If missing → **AS Notes: Initialise Workspace**
2. **Is the file indexed?** If backlinks/tasks are missing for a specific file:
   - Check `.asnotesignore` - is the file matched by an exclude pattern?
   - Check VS Code `files.exclude` / `search.exclude` settings - AS Notes respects these
   - Was the file changed outside VS Code? The index reads such changes when the workspace loads and then every `as-notes.periodicScanInterval` seconds (300 by default). A file open in an editor is indexed as it is typed in
3. **Is the index stale?** Suggest **AS Notes: Rebuild Index** if features worked before but stopped
4. **Is the extension in a bad state?** (e.g. WASM errors after crash) → **AS Notes: Clean Workspace**, then re-initialise
5. **Pro feature without licence?** Check `as-notes.licenceKey` is set. Status bar should show **AS Notes (Pro)**
6. **Performance issues?** Check if the workspace is under file sync tool management (OneDrive, Dropbox, Google Drive) - these can cause slowness. Recommend Git instead
7. **Enable logging** for deeper diagnosis: set `as-notes.enableLogging` to `true` (requires reload), then check `.asnotes/logs/`

---

## Keyboard Shortcuts

| Action | Windows/Linux | macOS |
|---|---|---|
| Toggle todo | `Ctrl+Shift+Enter` | `Cmd+Shift+Enter` |
| Backlinks panel | `Ctrl+Alt+B` | `Cmd+Alt+B` |
| Daily journal | `Ctrl+Alt+J` | `Cmd+Alt+J` |
| Tasks panel | `Ctrl+Alt+T` | `Cmd+Alt+T` |
| Calendar | `Ctrl+Alt+C` | `Cmd+Alt+C` |
