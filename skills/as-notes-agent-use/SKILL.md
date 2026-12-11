---
name: as-notes-agent-use
description: "Use when working with the AS Notes VS Code extension - a Personal Knowledge Management System (PKMS). Two use cases: (1) writing/contributing notes in AS Notes format (wikilinks, task tags, aliases, journal entries, kanban cards, outliner mode) - notes can also be published as a static HTML site, and (2) helping users use, configure, and troubleshoot AS Notes (settings, commands, keyboard shortcuts, workspace setup, backlinks, encryption). Use this skill whenever the user mentions AS Notes, .asnotes, wikilinks, [[double bracket links]], backlinks, outliner mode, kanban boards, encrypted notes, .enc.md, daily journal, task tags (#P1, #P2, #W, #D-), slash commands, todo toggle, task panel, rebuilding the index, .asnotesignore, or any as-notes.* VS Code setting. Also use when the user is writing or editing markdown notes that use wikilink syntax, managing tasks with priority/due-date tags, setting up a notes workspace, or publishing notes to static HTML."
---

# AS Notes - VS Code Extension

AS Notes turns VS Code into a PKMS. Activates when `.asnotes/` exists at the notes root: the workspace folder, or the subfolder named by `as-notes.rootDirectory`.

- VS Code Marketplace: `appsoftwareltd.as-notes`
- Docs: https://docs.asnotes.io
- Format: https://docs.asnotes.io/as-notes-format.html is the full description of how notes are named, linked and written. An initialised workspace holds the same text at `.asnotes/as-notes-format.md`, and its `AGENTS.md` points there. Where this skill and that page differ, the page is right.
- Demo: https://github.com/appsoftwareltd/as-notes-demo-notes

---

## Source Code

If you need more detail on the workings of AS Notes than you find included in this skill document, the source is at https://github.com/appsoftwareltd/as-notes

---

## Agent Directives

### When writing or editing notes (use case 1)

- Always use `[[wikilinks]]` for cross-references between pages - never raw markdown links for internal pages
- Omit `.md` in wikilinks: `[[My Page]]` not `[[My Page.md]]`
- Name note files in title case with spaces - `Note Name.md`, not `note-name.md`. See [Note File Naming](#note-file-naming)
- `title:` is publish-only display text; it cannot name or find a note. `aliases:` can, but never in a tree you publish - the publish tool ignores aliases
- Put task tags (`#P1`, `#D-YYYY-MM-DD`, etc.) straight after the checkbox, before the task's text - do not invent new tag formats
- In an outline, start each line with `- ` and nest with spaces (2 for each level unless `as-notes.outlinerIndentSize` says otherwise)
- When the user's notes may be published as a static HTML site, ensure wikilinks and structure are clean - the `publish` tool converts them to relative `.html` links
- See [Writing Notes in AS Notes Format](#writing-notes-in-as-notes-format) for templates

### When helping or troubleshooting (use case 2)

- Check whether `.asnotes/` exists before suggesting features that require an initialised workspace
- Refer users to specific commands (e.g. **AS Notes: Rebuild Index**) rather than manual workarounds
- For backlink/index issues, follow the troubleshooting checklist in [references/settings-and-troubleshooting.md](references/settings-and-troubleshooting.md)
- Quote exact setting names (`as-notes.*`) and keyboard shortcuts for the user's platform
- See reference sections below for full feature details

---

## Note File Naming

The filename is the note's identity: wikilinks, the Search panel, `[[` autocomplete and the
published URL all resolve against it.

- **Title case with spaces, every word capitalised** - `Document Editor.md`, not
  `document-editor.md`, so `[[Document Editor]]` reads as English in a sentence.
- **Letters, digits, spaces and hyphens only.** Reword rather than substitute:
  `Sync: Overview` → `Sync Overview`, `Import & Export` → `Import And Export`.
- **Exceptions:** `index.md`, the published home page, is lowercase by convention (publish finds
  it in any case); journals, kanban cards and any numbered or dated files keep their sortable prefix.

Casing never breaks a link - index and publish resolver both match case-insensitively. Word
boundaries and punctuation do. Renaming `local-folders.md` → `Local Folders.md` keeps the
published URL (`slugify` maps spaces and `-` alike) but orphans every `[[local-folders]]`;
renaming from the VS Code explorer rewrites wikilinks, plain markdown links it does not.

Punctuation vanishes silently. `slugify` strips everything outside `[a-z0-9-]`, so
`Import & Export.md` and `Import Export.md` both come to `import-export`. Neither overwrites the
other: one is published as `import-export.html` and the other as `import-export-<8 hex digits>.html`,
an address nobody will guess. `/ ? < > \ : * | "` become `_` in the file a wikilink targets, so
`[[Guides/Setup]]` means the file `Guides_Setup.md` and is never a path; `[` `]` break wikilink parsing.

| | Read by | Affects |
|---|---|---|
| **Filename** | everything | resolution, search, published URL |
| **`aliases:`** | index, Search panel, `[[` autocomplete - **extension only** | a second name for a note |
| **First `# H1`** | index (`pages.title`) | labels and sort order in Tasks and Backlinks panels |
| **`title:`** | publish only | `<title>`, nav label, RSS - never the URL, never search |

`title:` therefore cannot make a note findable. `aliases:` can, but publish ignores aliases and
emits a dead placeholder for an alias link - so keep aliases to notes you do not publish.

---

## Writing Notes in AS Notes Format

### Front Matter (YAML)

Optional YAML front matter between `---` fences at the top of the file. All fields are optional.

```markdown
---
public: true
title: My Page Title
order: 1
description: A short description for SEO
layout: docs
assets: true
retina: true
draft: false
date: 2025-03-23
aliases:
  - Short Name
  - Another Name
---
```

| Field | Type | Description |
|---|---|---|
| `public` | boolean | Page included in published output. Required unless `--default-public` / `defaultPublic` config is set |
| `title` | string | **Publish only.** `<title>` and nav label; defaults to filename. Never read by the index, search panel or wikilink resolution |
| `order` | number | Nav sort order. Lower numbers appear first. Unordered pages sort alphabetically after ordered ones |
| `description` | string | Injected as `<meta name="description">` for SEO |
| `layout` | string | Per-page layout override: `docs`, `blog`, `minimal`, or custom name |
| `assets` | boolean | Enable asset (image) copying for this page. Required unless `--default-assets` is set |
| `retina` | boolean | Apply retina sizing (half intrinsic width) to all images on this page |
| `draft` | boolean | Exclude from output unless `--include-drafts` is passed |
| `date` | string | Date (`YYYY-MM-DD`) for blog-style display, RSS feed ordering, and sitemap `<lastmod>` |
| `aliases` | string[] | **Extension only.** Alternative names for wikilink resolution (list or inline `[A, B]`). Publish ignores aliases |

**Nav ordering logic** (from source): `index` always first → pages with `order` sorted numerically → remaining pages alphabetically by `title` (or filename).

**Slash commands for front matter** (type `/` in editor):
- `/Public` — toggle `public: true/false`
- `/Layout` — cycle through `docs` → `blog` → `minimal`
- `/Retina` — toggle `retina: true/false`
- `/Assets` — toggle `assets: true/false`

### Standard page

```markdown
---
aliases:
  - Short Name
  - Another Name
---

# Page Title

Link to [[Page Name]] by its name alone, whichever folder it is in.
Nested wikilinks: [[Specific [[Topic]] Details]].
```

- YAML front matter optional; see [Front Matter](#front-matter-yaml) for all supported fields
- First `# heading` is the page title in the index, falling back to the filename stem; `title:` does **not** override it
- Omit `.md` in wikilinks - `[[My Page]]` resolves to `My Page.md`

### Task lines

```markdown
- [ ] Plain task
- [ ] #P1 Critical
- [ ] #P2 #W #D-2026-03-20 Waiting on approval
- [x] #P3 #C-2026-03-15 Low priority, completed
- [x] Completed task
```

- A task line is `-` or `*`, a space, `[ ]` or `[x]`, a space, then the text. `+ [ ]` and `1. [ ]` are not listed in the Tasks panel
- Tags go straight after the checkbox, before the text, with a space between each. A tag after the first word of the text is read as text
- The tags are `#P1`, `#P2`, `#P3` (priority), `#W` (waiting), `#D-YYYY-MM-DD` (due) and `#C-YYYY-MM-DD` (completed), written exactly so. Of two of one kind, the first counts
- Tags are stripped from the text shown in the Tasks panel

### Daily journal entry

File: `journals/2026-03-15.md` (folder configurable via `as-notes.journalFolder`). A workspace from an older release may hold `2026_03_15.md` files: keep the form the folder uses.

```markdown
# 2026-03-15

## Tasks
- [ ] Morning standup
- [ ] Review [[Project Alpha]] PR

## Notes
Discussed [[Team Meeting]] outcomes with [[Alice]].
```

### Outliner-mode page

Each line begins with `- `, nested by indentation: 2 spaces for each level unless `as-notes.outlinerIndentSize` says otherwise. Outliner mode changes how keys act on such lines; it does not check or reformat a page. A page title must be a `# ` heading at the start of a line, so `- # Title` is not one.

```markdown
- Top level idea about [[Topic]]
  - Supporting detail
    - Nested detail
- [ ] #P2 #D-2026-03-20 Task
  - [ ] Sub-task
```

### Kanban card file

Save as `card_<slug>_<id>.md` inside the lane's folder, `kanban/<board-slug>/<lane-slug>/`. The slug is the title in lower case with `_` between words, and the id is six characters from a to z and 0 to 9: `card_order_seeds_k3f9x2.md`. The folder a card is in is its lane, and moving the file to another lane folder moves the card.

```markdown
---
title: Card title
created: 2026-03-15T10:00:00.000Z
updated: 2026-03-15T10:00:00.000Z
description: Card description.
priority: p2
assignee: Sam
labels:
  - garden
dueDate: 2026-03-20
---

## entry 2026-03-16 A dated entry
Text of the entry.
```

- `title` is required. Every other key is optional and is left out when it has no value
- The description is the `description` key. The text below the front matter is kept as written, and its `## entry YYYY-MM-DD Title` sections show on the card as entries
- `priority` is `p1` to `p5`. A `lane:` key is not read

---

## Workspace Initialisation

Requires `.asnotes/` at the notes root (the workspace folder, or `as-notes.rootDirectory` under it). Without it: passive mode (no index, commands prompt to initialise).

**Initialise:** Command Palette → **AS Notes: Initialise Workspace**

- **AS Notes: Rebuild Index** - drop and recreate the index
- **AS Notes: Clean Workspace** - remove `.asnotes/`, reset to passive mode (preserves `.asnotesignore`)

### .asnotesignore

Gitignore-syntax file at workspace root. Watched; re-scans on change. Default:

```
logseq/
.obsidian/
.trash/
node_modules/
```

- No `/` prefix → matches at any depth; `/` prefix → anchored to workspace root
- VS Code `files.exclude` / `search.exclude` settings are also respected

---

## Supported File Types

`.md`. A `.markdown` file is indexed for its own links and tasks, but a wikilink cannot reach it and it is not published.

---

## Wikilinks

```markdown
[[Page Name]]
[[Outer [[Inner]] text]]    ← nested; each balanced pair is a valid link
```

A link names a file, never a path: `[[Page Name]]` finds `Page Name.md` in any folder, and a `/` in a link is read as `_`. There is no `|display text` and no `#heading`.

**Resolution order:** direct filename match → alias match → a new file in the notes folder (`as-notes.notesFolder`, default `notes`), or beside the source note when `as-notes.createNotesInCurrentDirectory` is on

**Disambiguation** (multiple files with same name): same directory wins, otherwise closest folder by distance.

**Aliases** - YAML front matter: `aliases: [Short Name, Another Name]`
`[[Short Name]]` navigates to the page declaring that alias. Hover shows `Short Name.md → ActualPage.md`. Backlink counts include alias refs.

**Rename sync** - editing wikilink text and moving the cursor away offers to rename the `.md` file and update all matching links.

**Autocomplete** - type `[[` to list all pages/aliases; selecting appends `]]`.

**Colour** - `as-notes.wikilinkColour` (hex, e.g. `#3794ff`); empty = theme default.

---

## Task / TODO Management

**Toggle:** `Ctrl+Shift+Enter` / `Cmd+Shift+Enter` - cycles `plain → - [ ] → - [x] → plain` on the current line. Multi-cursor supported.

### Metadata tags

| Tag | Description |
|---|---|
| `#P1` / `#P2` / `#P3` | Priority - Critical / High / Normal |
| `#W` | Waiting |
| `#D-YYYY-MM-DD` | Due date |
| `#C-YYYY-MM-DD` | Completion date |

Tags stripped from display. First priority tag wins. Dates: `YYYY-MM-DD`.

### Tasks sidebar - `Ctrl+Alt+T` / `Cmd+Alt+T`

**Group By:** Page · Priority (P1→P2→P3→None, sorted by due date) · Due Date (Overdue/Today/This Week/Later/None) · Completion Date

**Filters:** TODO ONLY (default on) · WAITING ONLY · Filter by page (case-insensitive)

---

## Search Panel

Always-present webview (`as-notes-search`) at the top of the AS Notes sidebar in full mode; no
command or keybinding. Type to filter, **Enter** or **Go To** navigates.

| Kind | Label | Detail |
|---|---|---|
| page | filename stem | containing directory |
| alias | alias name | `→ CanonicalStem` |
| forward | uncreated wikilink target | marked **New**; selecting it creates the file |

Matches that label only - case-insensitive substring. It never reads `title:`, headings or body
text. For full-text search use VS Code's own find-in-files.

---

## Backlinks Panel - `Ctrl+Alt+B` / `Cmd+Alt+B`

All incoming wikilink references to the current file, displayed as context chains.

- **Flat by page** (default) - sorted by source page name
- **Grouped by chain** - grouped by link chain pattern (e.g. `[[Project]] → [[Tasks]] → [[Topic]]`)
- Default mode: `as-notes.backlinkGroupByChain` (default `false`)
- Context verbosity: compact or wrapped - `as-notes.backlinkWrapContext` (default `false`)
- Right-click any wikilink → **View Backlinks** for that page (works with aliases and forward refs)

---

## Daily Journal - `Ctrl+Alt+J` / `Cmd+Alt+J`

Creates or opens today's file. Filename: `YYYY-MM-DD.md` in `journals/` (or `as-notes.journalFolder`). Template: `Journal.md` in the templates folder (`templates/`, or `as-notes.templateFolder`), `# {{date}}` by default, with its placeholders filled in on creation. Folder and template auto-created on first use.

**Calendar** view in the AS Notes sidebar (`Ctrl+Alt+C` / `Cmd+Alt+C`): pick a day to open its journal, or create it. **AS Notes: Open Journal for Date** asks for the date instead.

---

## Slash Commands

Type `/` in any markdown file. Filter by typing. Suppressed in code blocks, inline code, and YAML front matter.

### General

| Command | Action |
|---|---|
| **Today** | Insert `[[YYYY-MM-DD]]` wikilink |
| **Date Picker** | Date input → insert as wikilink |
| **Code (inline)** | Insert `` ` ` `` with cursor inside |
| **Code (multiline)** | Insert fenced code block |
| **Table** | Prompt for cols/rows, insert table |
| **Table: Add Column(s)** | Add cols after cursor |
| **Table: Add Row(s)** | Add rows after cursor |
| **Table: Format** | Normalise column widths |
| **Table: Remove Row (Current)** | Remove row at cursor |
| **Table: Remove Column (Current)** | Remove column at cursor |
| **Table: Remove Row(s) Above/Below** | Prompt for count, remove |
| **Table: Remove Column(s) Right/Left** | Prompt for count, remove |
| **Template** | Pick a template and insert it at the cursor |
| **Card: Entry Date** | In a kanban card file: insert `## entry YYYY-MM-DD` |

Table and Template commands shown as **(Pro)** for free users.

### Task commands *(on a task line only)*

| Command | Action |
|---|---|
| **Task: Priority 1/2/3** | Insert/replace priority tag |
| **Task: Waiting** | Toggle `#W` |
| **Task: Due Date** | Date input → insert/replace `#D-YYYY-MM-DD` |
| **Task: Completion Date** | Date input → insert/replace `#C-YYYY-MM-DD` |

---

## Outliner Mode

Enable: `as-notes.outlinerMode` or **AS Notes: Toggle Outliner Mode**. Every line begins with `- `.

| Key | Action |
|---|---|
| **Enter** | New bullet at same indent (todo lines continue as `- [ ]`) |
| **Tab** | Indent one level (max: one deeper than line above) |
| **Shift+Tab** | Outdent one level |
| **Ctrl+Shift+Enter** | Cycle bullet → `- [ ]` → `- [x]` → bullet |
| **Ctrl+V / Cmd+V** | Each clipboard line → separate bullet |

**Code block completion** (all markdown files): type `` ``` `` + optional language + Enter → closing `` ``` `` inserted with cursor inside.

---

## File Drag & Drop / Paste

Drop files or paste images onto a markdown editor. Saved to `<workspace>/<as-notes.assetPath>/<filename>` (default: `assets`).

---

## Kanban Board *(Pro)*

```
kanban/<board-slug>/
  board.yaml
  <lane-slug>/card_<slug>_<id>.md
  assets/<card-id>/<filename>
```

See [Kanban card file](#kanban-card-file) above for card format. Priority levels: `p1` · `p2` · `p3` · `p4` · `p5` · `none`

Default lanes: **TODO**, **DOING**, **DONE** (TODO and DONE protected). Add/rename/reorder/remove additional lanes in the editor panel. Attach files to cards via drag & drop; size warning: `as-notes.kanbanAssetSizeWarningMB` (default 10 MB).

| Command | Description |
|---|---|
| **AS Notes: Open Kanban Board** | Open editor panel |
| **AS Notes: New Kanban Card** | Create card |
| **AS Notes: Convert Task to Kanban Card** | Make a card from a task line |
| **AS Notes: Select Kanban Board** | Pick board from list |
| **AS Notes: Create Kanban Board** | New board |
| **AS Notes: Rename Kanban Board** | Rename current board |
| **AS Notes: Delete Kanban Board** | Delete board and all data |

---

## Encrypted Notes *(Pro)*

`.enc.md` files are encrypted at rest, excluded from the search index, never read as plain text.

- **Algorithm:** AES-256-GCM, random 12-byte nonce per encryption
- **Key derivation:** PBKDF2-SHA256, 100,000 iterations
- **Storage:** passphrase in OS keychain (VS Code SecretStorage) - never written to disk
- **File marker:** `ASNOTES_ENC_V1:<base64url payload>` - detected by Git pre-commit hook

| Command | Description |
|---|---|
| **AS Notes: Set Encryption Key** | Save passphrase to keychain |
| **AS Notes: Clear Encryption Key** | Remove passphrase |
| **AS Notes: Create Encrypted Note** | New `.enc.md` file |
| **AS Notes: Create Encrypted Journal Note** | Today's journal as `.enc.md` |
| **AS Notes: Encrypt / Decrypt All Notes** | Encrypt or decrypt all `.enc.md` files |
| **AS Notes: Encrypt / Decrypt Current Note** | Encrypt or decrypt active file |

---

## Templates *(Pro)*

Any `.md` file under the templates folder (`templates/`, or `as-notes.templateFolder`), subfolders included, is a template. Insert one with the `/Template` slash command or **AS Notes: Insert Template**. `Journal.md` there is the daily journal's template.

Placeholders, filled in on insert: `{{date}}` (`YYYY-MM-DD`), `{{time}}`, `{{datetime}}`, `{{filename}}`, `{{title}}`, `{{cursor}}` (where the cursor lands), and date patterns built from `YYYY YY MM DD HH mm ss`. `\{{` writes a literal `{{`. When editing a template, keep its placeholders as written.

---

## KeePass Password Safe *(Pro)*

Opens, edits and creates standard KeePass KDBX 4 (`.kdbx`) safes from the **KeePass Password Safe** view in the AS Notes sidebar. The same file opens in KeePassXC and other KeePass apps. The safe is a file the person picks, anywhere on disk, unlocked with a master password and an optional key file.

**Leave `.kdbx` files and key files alone:** they are binary and secret. Never read, print, copy or move one, and never ask for the master password.

Commands, all under **AS Notes: KeePass Safe:** - Select Safe File, Create New Safe, Select Key File, Unlock, Lock, Add Entry, Add Group, Open Entry, Copy Username, Copy Password, Copy Authenticator Code, Filter Entries.

| Setting | Default | Description |
|---|---|---|
| `as-notes.safe.autoLock` | `true` | Lock after a period without use |
| `as-notes.safe.autoLockTimeoutSeconds` | `300` | Idle seconds before the lock. Min: `10` |
| `as-notes.safe.autoSaveOnLock` | `true` | Save pending changes when the safe locks |
| `as-notes.safe.clipboardClearSeconds` | `30` | Clear a copied username, password or code after this long. `0` never clears |
| `as-notes.safe.allowOpenAttachments` | `true` | Allow opening an attachment, which writes a decrypted temporary copy to disk |

---

## Agent Instructions

When a workspace loads, AS Notes writes three files for coding agents, unless `as-notes.agentInstructions` is `false`:

- `AGENTS.md` at the notes root: one section between `<!-- BEGIN AS NOTES ... -->` and `<!-- END AS NOTES -->`. Text outside the section is the person's and is kept; a change inside it is replaced at the next load
- `CLAUDE.md` beside it: a section holding `@AGENTS.md`, left out when the file already imports `AGENTS.md`
- `.asnotes/as-notes-format.md`: the format in full, rewritten on each load

**AS Notes: Remove Agent Instructions** takes them out and turns the setting off for the workspace.

---

## Pro Licence

Setting: `as-notes.licenceKey` (machine-scoped, not synced). Status bar shows **AS Notes (Pro)** when active. Contact: https://www.appsoftware.com/contact

---

## Settings, Troubleshooting and Shortcuts

**Read [references/settings-and-troubleshooting.md](references/settings-and-troubleshooting.md) when the user asks what a setting does or how to change one, reports that something does not work (missing backlinks or tasks, a stale index, a Pro feature that is locked), or asks for a keyboard shortcut.** It has the settings table, the troubleshooting checklist and the shortcuts. Quote setting names (`as-notes.*`) exactly as that file gives them.

---

## Publishing to Static HTML

Notes can be published as a website with `npx @appsoftwareltd/asnotes-publish`. **Read [references/publishing.md](references/publishing.md) when the user publishes notes, sets up a site config, a layout, a theme or `nav.md`, or asks about a published page's address or assets.** What a writer of notes needs without it:

- A note is published when its front matter says `public: true`, or when the site is run with `--default-public`
- The page's address comes from the file name: lower case, spaces and `_` as `-`, other characters dropped. `Garden Plan.md` becomes `garden-plan.html`
- Aliases are not followed: link by file name in notes that are published
- `nav.md` at the root is the navigation, and `index.md` is the home page
