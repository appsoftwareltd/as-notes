# Publishing AS Notes as a static site

For full documentation on static site publishing see https://docs.asnotes.io/publishing-a-static-site.html

The publish tool converts `.md` notes to a flat static HTML site. Run it with `npx @appsoftwareltd/asnotes-publish`, or build it from `publish/` in the repo.

- `[[wikilinks]]` → relative `.html` links; filenames slugified to kebab-case. Two names that come to the same slug do not overwrite each other: one gets `<slug>-<8 hex digits>.html`
- **Aliases are not resolved** - an `[[Alias]]` link becomes a placeholder page
- Auto-generates `<nav>` sidebar (or use custom `nav.md`)
- Creates placeholder pages for unresolved wikilink targets
- Content in `<article class="markdown-body">` (docs layout) or `<article class="blog-post">` (blog layout)
- Supports inline math (`$...$`), display math (`$$...$$`), and mermaid fenced code blocks
- Task tags (`#P1`, `#W`, etc.) rendered as styled badge spans
- Auto-generates TOC from h2/h3/h4 headings
- Generates `sitemap.xml` and `feed.xml` (RSS for pages with `date:`)
- **Wipes output directory before each run**

### Config file

JSON config at workspace root (e.g. `asnotes-publish.json`). For subdirectory input: `asnotes-publish.<dirname>.json`.

```json
{
    "inputDir": "./docs",
    "defaultPublic": true,
    "defaultAssets": true,
    "layout": "docs",
    "layouts": "./layouts",
    "includes": "./includes",
    "theme": "default",
    "themes": "./themes",
    "baseUrl": "",
    "retina": false,
    "includeDrafts": false,
    "stylesheets": [],
    "exclude": [],
    "outputDir": "./site"
}
```

### CLI flags

| Flag | Description |
|---|---|
| `--config <file>` | Load settings from JSON config file |
| `--input <dir>` | Source `.md` directory |
| `--output <dir>` | Output directory (wiped each run) |
| `--default-public` | Publish all pages unless `public: false` |
| `--default-assets` | Copy referenced assets unless `assets: false` |
| `--layout <name>` | Layout: `docs` (default), `blog`, `minimal`, or custom |
| `--layouts <path>` | Directory containing editable layout HTML templates |
| `--includes <path>` | Directory for `header.html` and `footer.html` partials |
| `--theme <name>` | Built-in CSS theme: `default` (light), `dark` |
| `--themes <path>` | Directory containing custom theme CSS files |
| `--retina` | Enable retina image sizing globally |
| `--base-url <prefix>` | URL path prefix for links/assets (e.g. `/docs`) |
| `--include-drafts` | Include pages with `draft: true` |
| `--stylesheet <url\|file>` | Add stylesheet (repeatable). Local files auto-copied |
| `--asset <file>` | Copy file to output (repeatable) |
| `--exclude <dirname>` | Exclude directory from scanning (repeatable) |

Default excluded directories: `templates`, `node_modules`, and every directory whose name starts with a dot. A `static` directory is handled apart: its markdown is published without `public: true`, and its other files are copied as they are.

### Custom navigation (`nav.md`)

Create `nav.md` at the input directory root to fully control sidebar navigation structure. Supports wikilinks, headings, lists, and `---` separators:

```markdown
## Getting Started

- [[Introducing AgentKanban]]
- [[Auth Flow]]

---

## Reference

- [[API Keys]]
- [[External API]]
```

`nav.md` is not published as a standalone page. If absent, auto-generated nav is used with `nav-current` class highlighting.

### Layouts

Three built-in layouts: `docs` (sidebar + content), `blog` (nav + article with date), `minimal` (content only). Custom layouts go in the `--layouts` directory as `<name>.html` files.

Template tokens: `{{title}}`, `{{header}}`, `{{nav}}`, `{{content}}`, `{{stylesheets}}`, `{{description}}`, `{{date}}`, `{{toc}}`, `{{footer}}`, `{{baseUrl}}`.

### Header/Footer partials

Create `header.html` and `footer.html` in the `--includes` directory. Supports `{{baseUrl}}` and `{{title}}` tokens.

### Asset pipeline

When enabled (per-page `assets: true` or `--default-assets`), local `<img src="...">` references are discovered, files copied to output, and paths rewritten. Supported retina formats: PNG, JPEG, GIF, WebP, BMP.

### Retina images

Three levels: per-image (`![alt {.retina}](img.png)`), per-page (`retina: true` front matter), or global (`--retina`). Sets `width` to half intrinsic dimensions.

`index.md` → `index.html` (shown as "Home"). Pages without `index.md` auto-generate a page index.
