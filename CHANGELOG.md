# Changelog

All notable changes to AS Notes will be documented here.

## Pending Release

- Fix: Selecting another safe file while a password safe was open no longer lets the next save overwrite it with the open safe. The open safe is saved and locked first, and is only ever written to the file it was opened from.
- Fix: Text typed into a safe entry while a save runs is kept. Saves run one at a time, and locking asks about unsaved edits when `as-notes.safe.autoSaveOnLock` is off. A lock you ask for leaves the safe open when it cannot be saved.
- Fix: Table commands keep text after an escaped pipe, column alignments and cells beyond the header. Formatting or removing a column could drop them.
- Fix: Pasting a line that ends in a line break into the middle of an outliner bullet keeps the text after the cursor.
- Fix: A kanban card whose description has a line of three dashes is no longer lost, and drags, edits and deletes made while a board reloads are kept. Creating a board with the name of an existing one no longer resets it.
- Fix: A licence key typed without hyphens, or with O for 0 or I or l for 1, is accepted.
- Fix: A page deleted or renamed just after an edit no longer comes back in autocomplete and search, edits to several files at once are all indexed, and ignored files and encrypted notes stay out of the index while they are edited.
- Fix: Renaming an alias changes only that alias, and keeps the file's line endings.
- Fix: A task that begins with a word like `#Waiting` or `#P10` is no longer read as tagged `#W` or `#P1`.
- Fix: The Backlinks panel no longer treats file names as code, folds the group you click, and shows its icons.
- Fix: The Search view no longer opens its list by itself after a save.
- Fix: Template placeholders such as `{{constructor}}` are left as they are.
- Fix: Deleting a kanban card asks first. What you typed in a card, and an open question, stay when the board changes elsewhere.
- Publishing: Text such as `$&` or `{{toc}}` in a page is published as written, and a blog post shows its title once.
- Security: Mermaid, KaTeX and the XML library of the password safe are updated.
- Publishing: Pages whose names differ only in characters dropped from the URL are published to files of their own, and names with no letters a to z or digits get a file name.

## [2.6.1] - 2026-07-10

- Feature: KeePass password safe (Pro). Open, edit, and create standard KeePass KDBX 4 (`.kdbx`) files directly in VS Code - interoperable with KeePassXC and other KeePass clients. Unlock with a master password plus an optional key file (composite key); the safe path and key-file path are stored per-machine and never committed. Browse groups and entries in the "KeePass Password Safe" sidebar with search, drag-and-drop to move items between groups, group create/rename/delete, and copy-to-clipboard (auto-clearing). Edit entries in a full Tailwind editor: standard and custom fields (add/rename/remove), tags, authenticator keys (TOTP - accepts otpauth URIs and Bitwarden-style base32 secrets, with the live code shown beneath the field), attachments (add/open/save/delete), icon (with previews, reflected in the sidebar), expiry, and browsable history with restore. New safes use Argon2id with a random per-file salt; a guided wizard walks through location, master password, and optional key-file generation. Idle auto-lock wipes the decrypted safe from memory. Settings: `as-notes.safe.autoLock`, `as-notes.safe.autoSaveOnLock`, `as-notes.safe.autoLockTimeoutSeconds`, `as-notes.safe.allowOpenAttachments`, `as-notes.safe.clipboardClearSeconds`.

## [2.5.0] - 2026-05-18

- Feature: Inline image rendering in the inline Markdown editor. A local image alone on its line and followed by at least one blank line now renders in the document (no hover needed): the alt text stays visible as a hoverable link, with the picture drawn into the blank lines below it, sized shrink-to-fit and keeping the last blank line clear as a margin — add blank lines to grant the image more space. Control the maximum size with Obsidian-style alt text suffixes: `![alt|300](path)` or `![alt|300x200](path)`. Settings: `as-notes.inlineEditor.images.enabled`, `as-notes.inlineEditor.images.maxHeightLines`.
- Feature: The image size hint is honoured in published HTML — `![alt|300](path)` emits `width`/`height` attributes and a clean `alt`.

## [2.4.3] - 2026-05-18

- Feature: Updates for static site publishing, including static pages, streamlined template generation options and new Tailwind based themes.

## [2.4.0] - 2026-04-01

- Feature: New publish options including Tailwind theme and front matter options

## [2.3.2] - 2026-04-01

- Feature: Improved outliner mode editing behaviours, particularly around fenced code blocks.

## [2.3.1] - 2026-03-31

- Feature: Improved page / wikilink rename merge behaviours.
- Feature: Mermaid / LaTeX rendering in published HTML (static site rendering).

## [2.3.0] - 2026-03-25

- Feature: Inline Markdown editor (Typora-like syntax shadowing). Bold, italic, headings, links, images, code blocks, tables, emoji, Mermaid diagrams, and LaTeX math are rendered inline with a three-state visibility model (rendered/ghost/raw). Toggle via command palette or editor title bar eye icon. Based on markdown-inline-editor-vscode by SeardnaSchmid (MIT).
- Feature: Detects conflicting Markdown Inline Editor extensions and offers to disable them.
- Feature: Outliner mode awareness -- bullet markers and checkbox syntax always remain visible when outliner mode is active.

## [2.2.9] - 2026-03-24

- Feature: Improved default themes for static HTML publishing.

## [2.2.8] - 2026-03-24

- Feature: Publishing to static HTML sites from AS Notes, including npm package for CI/CD.  

## [2.2.7] - 2026-03-23

- Feature: Move to offline licence activation for licence keys.

## [2.2.6] - 2026-03-19

- Bugfix: Non initialised directories showed permanent loading status in the sidebar / icon.

## [2.2.5] - 2026-03-19

- Calendar in side bar for navigating Journal files

## [2.2.4] - 2026-03-19

- Root directory setting so that AS Notes can be nested in project folders without interference

## [2.2.3] - 2026-03-18

- Templates and template placeholders
- Modified default note placement behaviour
- Kanban boards markdown formatting
- Kanban board card conversion from task (markdown todo)

## [2.2.0] - 2026-03-12

- Added Kanban boards
- Improved editor fenced codeblock completion behaviours in and out of outliner mode / context

## [2.1.1] - 2026-03-11

- Wikilink / alias search section in side bar
- Slash commands `/` for task #hashtags
- Rendering of task hashtags in HTML conversion

## [2.1.0] - 2026-03-10

- Add outliner mode

## [2.0.1] - 2026-03-10

- Fix sidebar display / readiness bug

## [2.0.0] - 2026-03-10

- Updated task view with hash tags for priority, due date, waiting

## [1.0.13] - 2026-03-06

- Documentation: LICENCE

## [1.0.12] - 2026-03-06

- Feature: Backlink pane improved layout and options for compact / wrapped context, flat ordering or grouping by wiki link chain.

## [1.0.11] - 2026-03-06

- Feature: Backlinks now based on mention and on indentation relationships - "outliner" style.

## [1.0.10] - 2026-03-05

- Bug Fix: Resolution of OOM on rebuild index for large (20k) `.md` file knowledge bases.

## [1.0.9] - 2026-03-04

- Feature: Added image drag drop / copy paste path handling and hover preview for images

## [1.0.8] - 2026-03-03

- Feature: Added encryption (`.enc.md`) files (Pro feature)

## [1.0.7] - 2026-03-02

- Documentation: Documentation / README

## [1.0.6] - 2026-03-02

- Feature: Daily journal

## [1.0.5] - 2026-03-02

- Feature: Backlinks panel
- Feature: Tasks panel

## [1.0.4] - 2026-03-02

- Alias matching query
