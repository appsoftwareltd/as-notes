---
order: 17
---

# AS Notes Format

This page describes the AS Notes Format, version 1: how the files of an AS Notes workspace are named, linked and written. It is for a program or a coding agent that reads or changes the notes outside the AS Notes extension. The notes are plain markdown. The rules here are the ones that break a link, a task or a file when they are missed.

AS Notes writes this text into every workspace as `.asnotes/as-notes-format.md` and points to it from `AGENTS.md`. See [Agent instruction files](#agent-instruction-files).

## The workspace

The notes root is the folder that holds `.asnotes/`. It is the workspace folder, or the subfolder named by the setting `as-notes.rootDirectory`. Every path on this page starts at the notes root.

| Path | What it holds | Changing it |
|---|---|---|
| `*.md`, in any folder | Notes | By the rules on this page |
| `journals/` | One note for each day | See [Daily journal](#daily-journal) |
| `notes/` | New notes made by following a link to a page that had no file | As any note |
| `templates/` | Templates, with `{{placeholders}}` the extension fills in | Keep the placeholders as written |
| `assets/` | Files pasted or dropped into notes | Add files. Notes reach them by path, so keep their names |
| `kanban/` | Boards and their cards | See [Kanban boards](#kanban-boards) |
| `*.enc.md` | Encrypted notes | Leave them as they are. See [Encrypted notes](#encrypted-notes) |
| `.asnotes/` | The index database, logs and this document | Leave it to the extension |
| `.asnotesignore` | Paths kept out of the index, in `.gitignore` syntax | Only when the person asks |
| `AGENTS.md`, `CLAUDE.md` | Instructions for coding agents | Outside the AS Notes section only |

The folder names `journals`, `notes`, `templates` and `assets` are the defaults of the settings `as-notes.journalFolder`, `as-notes.notesFolder`, `as-notes.templateFolder` and `as-notes.assetPath`. A workspace that changed one records it in `.vscode/settings.json`.

The index leaves out `.asnotes/`, every folder with the name of the templates or assets folder at any depth, encrypted notes, and whatever `.asnotesignore` lists. A note moved into one of those disappears from search, backlinks and the Tasks panel.

## Notes and their names

- A note is a `.md` file. Its file name without `.md` is the note's name, and links, search and autocomplete all go by that name. Use `.md`: a `.markdown` file is indexed, but a link cannot reach it and it is not published.
- Name a note as a title, in letters, digits, spaces and hyphens: `Garden Plan.md`. A name that contains any of `/ ? < > \ : * | "` cannot be linked to.
- Give each note a name no other note has. Two notes in different folders may share a name, and a link then goes to the one in the linking note's own folder, or failing that the nearest folder.
- The first line that starts with `# ` is the note's title in the Tasks and Backlinks panels. Without one, the title is the file name.

## Wikilinks

`[[Page Name]]` links to the file `Page Name.md`, in whichever folder it is.

- Write the note's whole name and nothing else. There is no `.md`, no folder path, no `|display text` and no `#heading`. Each of `/ ? < > \ : * | "` inside a link is read as `_`, so `[[Recipes/Bread]]` means a file named `Recipes_Bread.md`.
- Letter case is ignored for the letters a to z. An accented or non-Latin letter must match exactly.
- Spaces inside the brackets are part of the name: `[[ Bread ]]` is another page than `[[Bread]]`.
- A link stays on one line.
- A link may hold another: `[[Notes on [[Bread]] baking]]` is two links, one to `Bread.md` and one to the file `Notes on [[Bread]] baking.md`.
- A link to a page that has no file is allowed. The extension shows it as a page not yet created, and makes the file in `notes/` when a person follows the link.
- A note can have other names, listed under `aliases` in its front matter. `[[Short Name]]` then reaches the note that declares `Short Name`. A file of that name wins over an alias, and the publisher does not follow aliases.
- A line that begins with a single `[`, such as a markdown link or a footnote, has no wikilinks to the index. Begin such a line with other text.
- The index also counts a `[[link]]` written inside inline code or a code block.
- Link a file that is not a note, or a web address, with a markdown link: `[label](assets/plan.pdf)`.

## Renaming, moving and deleting a note

In VS Code, AS Notes offers to update the links when a note is renamed. Nothing does that for a rename made outside it, so do it in the same change. After renaming `Old Name.md` to `New Name.md`:

1. Replace `[[Old Name]]` with `[[New Name]]` in every note, in any letter case, also where it sits inside another link. `grep -rniF '[[Old Name]]' --include='*.md' .` finds them.
2. Rename every file that has `[[Old Name]]` in its own file name.
3. Tell the person that encrypted notes were not searched: a link inside one cannot be seen.

Moving a note to another folder under the same name breaks no link. Before deleting a note, search for links to it: each becomes a link to a page not yet created.

The index needs no command after a change on disk. It reads changed files when the workspace loads and then every 300 seconds (`as-notes.periodicScanInterval`). **AS Notes: Rebuild Index** reads everything at once.

## Front matter

A note may start with a YAML block between two `---` lines. The opening `---` is the first line of the file. When the block is not well formed, for example a blank line before it or no closing line, every key in it is read as absent.

| Key | Read by | Meaning |
|---|---|---|
| `aliases` | The extension | Other names for the note: a list of `- Name` lines, `[One, Two]`, or one name |
| `public` | The publisher | `true` publishes the note |
| `draft` | The publisher | `true` holds the note back from publishing |
| `title` | The publisher | The published page's title and its label in the navigation. The extension does not read it |
| `order`, `description`, `layout`, `assets`, `retina`, `date`, `author`, `image` | The publisher | See [Publishing a Static Site](https://docs.asnotes.io/publishing-a-static-site.html) |

Keep the keys a note already has, and write `true` or `false` for `public` and `draft`. The publisher stops, and publishes nothing, when it cannot read one of those two values.

## Tasks

A task is one line: optional indentation, `-` or `*`, a space, `[ ]` or `[x]`, a space, then the text.

```markdown
- [ ] Water the beans
- [ ] #P1 #D-2026-03-20 Send the seed order
- [x] #C-2026-03-15 Clear the shed
```

- The Tasks panel does not list a line written as `+ [ ]`, `1. [ ]`, `- []` or `-[ ]`.
- Task tags go straight after the checkbox, before the text, with a space between each. They are `#P1`, `#P2` and `#P3` for priority, `#W` for waiting, `#D-YYYY-MM-DD` for the due date and `#C-YYYY-MM-DD` for the completion date, written exactly so.
- A tag placed after the first word of the text is read as text. Of two tags of one kind, the first counts.
- To complete a task, change `[ ]` to `[x]` and keep the rest of the line. Add a `#C-` date only when the person asks for one.
- A task line inside a code block is listed too.

## Daily journal

- A day's note is `journals/YYYY-MM-DD.md`, by the local date. A workspace started on an older release may hold `YYYY_MM_DD.md` files: keep the form the folder already uses.
- The extension makes a day's note from `templates/Journal.md`, which is `# {{date}}` unless the person changed it. To add to a day that has no file, create the file with the template's text and each placeholder filled in: `{{date}}` is that day as `YYYY-MM-DD`.
- Add to an existing day's note, and keep what is there.
- Link to a day with `[[2026-03-15]]`.

## Outlines

Many notes are outlines: each line is a `- ` bullet, nested by indentation. Follow the file you are in.

- Use `- ` for a bullet. The extension's outliner keys act on hyphen bullets only.
- Indent with spaces, by the workspace's step: `as-notes.outlinerIndentSize`, 2 unless changed.
- Put a bullet at most one step deeper than the bullet above it.
- Keep the indentation of lines you do not change, and run no markdown formatter over a note. A bullet's children are the lines indented under it, so a changed indent moves them to another parent.

## Kanban boards

```text
kanban/<board>/board.yaml
kanban/<board>/<lane>/card_<slug>_<id>.md
kanban/<board>/assets/<card id>/<file>
```

- A card's lane is the folder its file is in. Move a card by moving its file to another lane folder of the same board.
- `board.yaml` has the keys `name`, `lanes`, `users` and `labels`. Each of the last three is a list of names. The lanes `todo` and `done` always exist. Keep the file valid YAML: the board refuses to save while it cannot read it.
- A card is a file named `card_….md` directly in a lane folder, whose front matter has a `title`. Its name without `.md` is the card's id. For a new card use `card_<slug>_<id>.md`: the title in lower case with `_` between words, then six characters from a to z and 0 to 9.
- The card's description is the `description` key of its front matter. The text below the front matter is kept as written, and a section headed `## entry YYYY-MM-DD Title` shows on the card as a dated entry.
- `priority` is one of `p1` to `p5`. The other keys are `created` and `updated` (ISO date and time), `assignee`, `labels`, `dueDate`, `sortOrder`, `waiting` and `assets`.
- The board rewrites a card's front matter when it saves, so key order and quoting can change.
- A card file is also a note: its links and tasks are indexed.

```markdown
---
title: Order seeds
created: 2026-03-15T10:00:00.000Z
updated: 2026-03-15T10:00:00.000Z
description: Beans, peas and two kinds of squash.
priority: p2
---

## entry 2026-03-16 Catalogue arrived
Prices are up on last year.
```

## Encrypted notes

A file whose name ends in `.enc.md` is an encrypted note. Read it and change nothing in it.

- Encrypted, it is one line that starts `ASNOTES_ENC_V1:`. Any change to that line, a re-wrap included, makes the note unreadable for good.
- It can also be in plain text while its owner works on it. It is still private: keep its text out of other files, commits and messages.
- Encrypted notes are not indexed and not published, and a rename does not update links inside them.
- A git hook refuses a commit that holds a `.enc.md` file in plain text. Leave the hook in place.

## Agent instruction files

Each time a workspace loads, AS Notes checks three files and writes them where they differ:

| File | What AS Notes owns |
|---|---|
| `AGENTS.md` at the notes root | One section, between the comment lines `<!-- BEGIN AS NOTES … -->` and `<!-- END AS NOTES -->`. It holds the rules for every edit and points to this document |
| `CLAUDE.md` at the notes root | One section with the line `@AGENTS.md`, because Claude Code reads `CLAUDE.md`. It is left out when the file already imports `AGENTS.md` |
| `.asnotes/as-notes-format.md` | The whole file: this page |

- Text above and below a section belongs to the person and is kept. Put house rules for agents there. A change inside a section is replaced at the next load.
- Neither file is a note. They are not indexed, and the publisher publishes one only when its own front matter says `public: true`.
- The setting `as-notes.agentInstructions` turns the writing off: set it to `false` in the Workspace settings for one workspace, or in the User settings for all of them. The files then stay as they are.
- The command **AS Notes: Remove Agent Instructions** takes the two sections and the document out, and turns the setting off for the workspace.
- When the notes root is a subfolder of a larger project, an agent started at the project's top may not read an `AGENTS.md` further down. Add a line to the project's own `AGENTS.md` that names this folder's `AGENTS.md`.

## Publishing

Notes can be published as a website with `asnotes-publish`. See [Publishing a Static Site](https://docs.asnotes.io/publishing-a-static-site.html). What a writer of notes needs from it:

- A note is published when its front matter says `public: true`, or when the site publishes every note by default.
- A page's address comes from the file name: lower case, with spaces and `_` as `-`, and every other character outside a to z, 0 to 9 and `-` dropped. `Garden Plan.md` becomes `garden-plan.html`.
- A link is followed by file name, as in the extension, and also when it differs only in spaces, hyphens and underscores. A link to an alias leads to an empty placeholder page.
- `nav.md` at the root is the site's navigation, and `index.md` is its home page.
