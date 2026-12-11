---
order: 10
---

# Publishing a Static Site

AS Notes converts your markdown notes into a static website you can deploy anywhere. Wikilinks resolve automatically, a navigation sidebar is generated, and output is clean HTML with zero dependencies.

This documentation website was built with the same tool.

## Quick Start (VS Code)

1. Open the command palette (`Ctrl+Shift+P`) and run **AS Notes: Publish to HTML**
2. The setup wizard walks you through 9 steps (template set, input directory, output directory, layout, theme, etc.)
3. Your settings are saved to a JSON config file (e.g. `asnotes-publish.json`) -- subsequent runs use them automatically

Open the output folder in a browser to preview your site.

### Quick Start (CLI)

You can pass options directly:

```bash
npx @appsoftwareltd/asnotes-publish --input ./notes --output ./docs-publish --default-public --default-assets --theme default
```

Or use a config file (created by the wizard, or written by hand):

```bash
npx @appsoftwareltd/asnotes-publish --config ./asnotes-publish.json
```

Preview locally:

```bash
npx serve ./docs-publish
```

## Choosing What to Publish

By default, only pages with `public: true` in their front matter are converted:

```yaml
---
public: true
---
```

Pass `--default-public` (or set `defaultPublic: true` in the config) to invert this -- all pages are published unless they have `public: false`.

`AGENTS.md` and `CLAUDE.md` at the root of the input folder are the exception. They hold instructions for coding agents (see [[AS Notes Format]]), so `--default-public` does not publish them. Each is published only when its own front matter says `public: true`.

`public` and `draft` are read in every way YAML writes true and false: `true`, `yes`, `on` and `false`, `no`, `off`, in any case, in quotes, and with a comment after the value (`public: false # keep private`).

If the converter cannot read a page's `public` or `draft`, it stops before it writes anything and names the page and the line. This happens for a value such as `public: maybe`, a key indented under another key, and front matter that does not start on line 1 or has no closing `---`. A page is never published because its setting could not be read.

### Pages With the Same Name

A wikilink names a page by its file name, so two files of the same name in different folders share one link. Each file is published or left out by its own front matter. `[[Notes]]` leads to the first public one in the order of their paths, the others get a file name with a hash after it (`notes-1a2b3c4d.html`), and the log says which is which.

### Encrypted Files

Files ending in `.enc.md` are always excluded, in the static directory too. This is a hardcoded safety measure.

### Drafts

Pages with `draft: true` are excluded. Include them with `--include-drafts` for preview builds.

### Excluding Directories

`templates` and `node_modules` are excluded by default, and so is every directory whose name starts with a dot, such as `.trash`, `.obsidian` and `.git`. Add more with `--exclude`:

```bash
asnotes-publish --config ./asnotes-publish.json --exclude archive --exclude scratch
```

Markdown files are found by their extension in any case (`.md`, `.MD`). A symbolic link to a markdown file is not followed, and the log names each one that was passed over.

### The Output Directory

Publishing replaces the whole output directory, and only after every page has been read, checked and converted. A run that stops with an error leaves the directory as it was.

The converter refuses an output directory that could hold your notes: the input directory itself, a directory that contains it, or an existing directory inside it that holds anything other than a site published before.

### Dead Links

When a public page links to a non-public page via wikilink, the link renders as a dead link and a warning is logged.

### Missing Pages

A wikilink finds a page by its file name in any case. Spaces, underscores and hyphens count as the same, so `[[2026_03_01]]` finds `2026-03-01.md`. Any other name is a missing page and gets a placeholder: with only `C.md`, `[[C#]]` does not lead to the page `C`.

## Front Matter

Control per-page behaviour with YAML front matter:

```yaml
---
public: true
title: My Page Title
order: 1
description: A short description for SEO
layout: docs
assets: true
retina: false
draft: false
date: 2025-03-23
author: Your Name
---
```

All fields are optional.

| Field | Type | Default | Description |
|---|---|---|---|
| `public` | boolean | -- | Include in output (required unless `--default-public`) |
| `title` | string | filename | Page title for `<title>` and nav |
| `order` | number | -- | Nav sort order (lower first, then alphabetical) |
| `description` | string | -- | `<meta name="description">` for SEO |
| `layout` | string | global | Per-page layout override |
| `assets` | boolean | -- | Enable asset copying for this page |
| `retina` | boolean | -- | Override global retina setting for this page |
| `draft` | boolean | false | Exclude unless `--include-drafts` |
| `date` | string | -- | Date for blog display and RSS ordering |
| `author` | string | -- | Author name (shown in blog layout) |

### Slash Commands

Type `/` in any markdown file in VS Code to quickly toggle front matter fields:

- **/Public** -- toggle `public: true/false`
- **/Layout** -- cycle through `docs`, `blog`, `minimal`
- **/Retina** -- toggle `retina: true/false`
- **/Assets** -- toggle `assets: true/false`

## Home Page

If your notes include `index.md`, it becomes the home page. If no `index.md` exists among your public pages, one is auto-generated with links to all published pages. `[[index]]` links to the home page in both cases.

### Blog Index Page

When using the `blog` layout without an `index.md`, the converter auto-generates a blog index with:

- **Recent Posts** -- card-style previews of the 3 most recent posts (title, date, excerpt)
- **More Posts** -- a compact date + title list for remaining posts in the current year
- **Archive** -- grouped by year for older posts

The excerpt is the first ~160 characters of the rendered page content.

## Images and Assets

### Asset Copying

Asset copying is opt-in. Enable it per-page with `assets: true` in front matter, or globally with `--default-assets`.

The converter discovers local `<img src="...">` references, resolves paths relative to the source file, copies files to the output directory, and rewrites paths in the HTML. Absolute URLs and data URIs are left untouched.

### Manual Assets

Copy specific files (e.g. favicons) with `--asset`:

```bash
asnotes-publish --config ./asnotes-publish.json --asset ./favicon.ico
```

### Retina Images

Retina image sizing is **enabled by default**. The converter reads each image's intrinsic width and sets a `width` attribute at half that value, so images render crisp on high-DPI displays. A `retina` CSS class is added for `image-rendering: crisp-edges`.

To disable retina globally, set `retina: false` in your config file or pass `--no-retina`. To disable for a single page, add `retina: false` to its front matter. A page with `retina: true` has it when it is off globally.

You can also mark individual images as retina regardless of the global setting by appending `{.retina}` to the alt text:

```markdown
![screenshot {.retina}](assets/screenshot.png)
```

Supported formats for width detection: PNG, JPEG, GIF, WebP, BMP.

## Layouts

Three built-in layouts are available:

| Layout | Description |
|---|---|
| `docs` | Navigation sidebar + content area (default) |
| `blog` | Blog-style article with home link, post title, date, and author |
| `minimal` | Content only, no navigation |

Set the layout globally with `--layout blog` or per-page with `layout: blog` in front matter.

In the published output, these will produce `blog.html`, `docs.html` and `minimal.html` files. The layout used will depend on the layout property in the `asnotes-publish.<configuration>.json` file or in the page front matter.

You can modify the template files once produced according to your needs. For example you may want to add an analytics tracking script. This can be done my adding to the `header` section of each layout `.html` file (`blog.html`, `docs.html`, `minimal.html`) e.g:

```html
<!DOCTYPE html>
<html lang="en">

    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>{{title}}</title>
        <link rel="preconnect" href="https://fonts.googleapis.com">
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
        <link href="https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,300..700;1,14..32,300..700&display=swap" rel="stylesheet">
        {{stylesheets}}{{meta}}
        <script defer src="https://yourdomain.com/analytics.js" data-website-id="12345"></script>
    </head>

    <body data-layout="blog">
        {{header}} <article class="blog-post">
            {{home-link}}{{heading}}{{image}}{{date}}{{author}}{{toc}}
            {{content}}
        </article>
        {{footer}}</body>

</html>
```

### Custom Layouts

The setup wizard creates a **layouts directory** with editable copies of all three built-in layouts. You can modify these or create new ones. Reference custom layouts by name (without `.html`).

#### Template Tokens

| Token | Replaced with |
|---|---|
| `{{title}}` | Page title (escaped) |
| `{{heading}}` | `<h1>` post title (blog layout) |
| `{{header}}` | Header partial HTML |
| `{{nav}}` | Navigation sidebar HTML |
| `{{home-link}}` | Back-to-index link (blog posts) |
| `{{content}}` | Rendered markdown body |
| `{{stylesheets}}` | `<link>` tags |
| `{{meta}}` | `<meta name="description">` tag |
| `{{date}}` | `<time>` element |
| `{{author}}` | Author display |
| `{{image}}` | Featured image |
| `{{toc}}` | Table of contents |
| `{{footer}}` | Footer partial HTML |
| `{{base-url}}` | URL path prefix |
| `{{site-title}}` | Site title text |
| `{{site-icon}}` | Site icon markup |

## Includes - Header, Footer, and Site Icon

The setup wizard creates an **includes directory** with three files. You can modify the content in this includes according to what you want to display on the published site:

- `header.html` -- site header (navbar, branding, links)
- `footer.html` -- site footer
- `icon.svg` -- site icon displayed in the header

### Site Icon

The converter looks for an icon file in the includes directory. It checks for `icon.svg`, `icon.png`, `icon.jpg`, `icon.jpeg`, `icon.webp`, and `icon.gif` in that order.

- **SVG** files are inlined directly into the HTML
- **Raster** files (PNG, JPG, etc.) are base64-encoded and emitted as `<img>` tags

To use your own icon, replace `icon.svg` (or drop in an `icon.png`) in the includes directory.

### Header Tokens

Header and footer partials support these tokens: `{{base-url}}`, `{{title}}`, `{{site-title}}`, `{{site-icon}}`.

Example `header.html`:

```html
<div class="site-header">
    <a class="site-title" href="{{base-url}}/">
        {{site-icon}}
        {{site-title}}
    </a>
    <span class="header-sep">|</span>
    <a href="https://github.com/me">GitHub</a>
</div>
```

Example `footer.html`:

```html
<div class="site-footer">
    <p>&copy; 2026 My Name. Built with <a href="https://www.asnotes.io">AS Notes</a>.</p>
</div>
```

## Custom Navigation

By default, the converter generates a sidebar nav listing all public pages. To take full control, create a `nav.md` file at the root of your input directory:

```markdown
## Guides

- [[Getting Started]]
- [[Publishing a Static Site]]

---

## Reference

- [[Settings]]
- [[Wikilinks]]
```

The rendered HTML replaces the auto-generated navigation. Wikilinks in `nav.md` resolve normally. The file is not published as a standalone page. Only the file at the root is the navigation: a note named `Nav.md` in a subfolder is a page like any other.

## Static Pages

Not every page on a site belongs in the blog feed or the documentation sidebar. A contact page, an about page, a legal notice -- these are standalone pages that should be routable at a fixed URL but shouldn't appear in the auto-generated navigation or blog index.

The converter automatically processes a `static` directory inside your input directory. Everything inside it is included in the published output:

- **Markdown files** are converted to HTML with full wikilink resolution, layout wrapping, and plugin support (math, mermaid, task tags)
- **All other files** (images, PDFs, text files) are copied verbatim

No front matter is required. Files are output at paths relative to the site root:

| Source path | Output path |
|---|---|
| `static/Contact.md` | `/contact.html` |
| `static/legal/Privacy.md` | `/legal/privacy.html` |
| `static/assets/logo.png` | `/assets/logo.png` |
| `static/robots.txt` | `/robots.txt` |

### Why Use Static Pages?

Regular published pages require `public: true` front matter (or `--default-public`) and appear in auto-generated navigation and blog indexes. Static pages bypass all of that -- they're published without front matter, never listed in nav, and never included in the blog feed or RSS. A static page that says `public: false` or `draft: true` is the exception: it is left out, as its front matter asks. Use them for:

- Contact, about, and legal pages
- Custom landing pages
- Files you want routable at a known URL (robots.txt, custom CSS, verification files, downloadable assets)

In the case of custom CSS, you can `<link>` to the files from the generated HTML files under `asnotes-publish.layouts.<publish configuration>`.

### Linking to Static Pages

Static pages participate in wikilink resolution. From any regular page or from `nav.md`, link with a standard wikilink:

```markdown
[[Contact]]
```

From layout partials (`header.html`, `footer.html`), use a regular HTML link:

```html
<a href="{{base-url}}/contact.html">Contact</a>
```

Static markdown pages can also link back to regular pages using wikilinks:

```markdown
Back to [[Home]]
```

### Front Matter (Optional)

Static markdown pages don't need front matter, but if present it's honoured:

```yaml
---
title: Get in Touch
layout: minimal
description: Contact us for support
---
```

This lets you override the page title, choose a different layout, or add an SEO description -- without the page appearing in navigation.

### Paths and Clashes

A static page in a subfolder is published in that subfolder (`static/legal/Privacy.md` becomes `/legal/privacy.html`). Its stylesheets, navigation, images and wikilinks lead from there, with or without a base URL.

A file of the static directory keeps the path it has there. When a note has the same name as a static page at the root (`About.md` and `static/About.md`), the static page is `about.html` and the note gets a file name with a hash after it. `[[About]]` and the navigation lead to the note. A `static/index.md` is the home page, and no index is generated. A static file named like a generated one (`sitemap.xml`, `feed.xml`, `retina.css`, a theme stylesheet) is published in its place. The log has a warning for each of these.

### Configuration

The static directory name defaults to `static`. To change it, set `staticDir` in your publish config:

```json
{
    "staticDir": "pages"
}
```

Or pass `--static-dir pages` on the CLI. Set to an empty string to disable static page processing entirely.

### Aliases Are Not Resolved

The converter resolves a wikilink by filename, treating spaces, hyphens and underscores alike. It does not read `aliases:` front matter, which is an editor feature of the extension. A link written as `[[Short Name]]` where `Short Name` is only an alias produces a **placeholder page**, not a link to the canonical page. Inside a folder you publish, link by filename.

### Special Files Summary

Three filenames have special behaviour in the converter:

| File | Behaviour |
|---|---|
| `index.md` | Becomes the home page (`/index.html`). If absent, an index is auto-generated. The name is matched in any case, so `Index.md` is the home page too. |
| `nav.md` | Rendered as the site navigation sidebar when it is at the root of the input directory. Not published as a standalone page. |
| `static/` | Directory of standalone pages and files. Always included in output, never in nav or blog feed. |

## Template Sets

The setup wizard offers two template sets that define the visual foundation for your site:

| Template Set | Description |
|---|---|
| `tailwind` | Modern — Inter font, zinc palette, auto light/dark via system preference |
| `github` | Classic — GitHub-inspired system font stack and colours, separate light/dark themes |

The template set determines the default layouts, themes, header, footer, and icon that are scaffolded when you create directories. Both sets produce the same HTML structure (so switching later only means regenerating the scaffold files).

The tailwind set includes a single `default` theme with automatic light/dark mode based on the user's OS preference — no toggle or JavaScript required.

## Themes

Available themes depend on the template set:

**Tailwind:**

| Theme | Description |
|---|---|
| `default` | Auto light/dark based on system preference |

**GitHub:**

| Theme | Description |
|---|---|
| `default` | Light theme — clean typography and layout |
| `dark` | Dark theme — inverted colours with comfortable contrast |

Set with `--theme default`. Themes are injected as the first stylesheet, so you can layer additional stylesheets on top with `--stylesheet`.

### Custom Stylesheets

```bash
asnotes-publish --config ./asnotes-publish.json \
  --stylesheet https://cdn.example.com/markdown.css \
  --stylesheet ./my-overrides.css
```

Local file paths are automatically copied to the output. Multiple `--stylesheet` flags are allowed.

## SEO

- `description:` front matter injects `<meta name="description">`
- Filenames are slugified to clean URLs (`Getting Started.md` → `getting-started.html`). Slugifying lowercases the name, turns spaces and underscores into hyphens, and discards every other character. When two names differ only in the discarded characters, the one that needs none discarded keeps the plain URL and the other's URL ends in a short code taken from its name (see [[Wikilinks]]). The converter warns when two files in different folders share a *filename*: those two still overwrite each other
- `title:` sets the `<title>` and the navigation label; it does **not** affect the URL, which always comes from the filename
- A `sitemap.xml` is auto-generated with all public pages
- An RSS feed (`feed.xml`) is generated for pages with a `date:` field

### Base URL

When deploying to a subdirectory (e.g. `https://example.com/docs/`), set a path prefix:

```bash
asnotes-publish --config ./asnotes-publish.json --base-url /docs
```

## Table of Contents

Every page gets a table of contents generated from `h2`--`h4` headings, rendered as a collapsible `<details>` element.

Each heading gets an id from its text: lower case, with hyphens between the words, and letters and digits of any script kept (`## Über uns` is `#über-uns`). A second heading with the same text gets `-1` after its id, a third `-2`. A heading with no letter or digit is `section`.

## Config File

Publish settings are stored in a JSON config file. The VS Code wizard creates this automatically.

### Schema

```json
{
    "inputDir": "",
    "outputDir": "./docs-publish",
    "defaultPublic": true,
    "defaultAssets": true,
    "layout": "docs",
    "layouts": "./layouts",
    "includes": "./includes",
    "theme": "default",
    "baseUrl": "",
    "retina": true,
    "includeDrafts": false,
    "siteTitle": "My Docs",
    "staticDir": "static",
    "stylesheets": [],
    "exclude": []
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `inputDir` | string | `""` | Input directory (relative to config file) |
| `outputDir` | string | `""` | Output directory |
| `defaultPublic` | boolean | `false` | Publish all pages unless `public: false` |
| `defaultAssets` | boolean | `false` | Copy referenced assets unless `assets: false` |
| `layout` | string | `"docs"` | Layout: `docs`, `blog`, `minimal` |
| `layouts` | string | `""` | Custom layouts directory |
| `includes` | string | `""` | Custom includes directory (header, footer, icon) |
| `theme` | string | `""` | Built-in theme: `default`, `dark` |
| `baseUrl` | string | `""` | URL path prefix |
| `retina` | boolean | `true` | Retina image sizing |
| `includeDrafts` | boolean | `false` | Include draft pages |
| `siteTitle` | string | `""` | Site title (shown in header navbar) |
| `staticDir` | string | `"static"` | Directory for static pages and files |
| `stylesheets` | string[] | `[]` | Stylesheet URLs or local paths |
| `exclude` | string[] | `[]` | Additional directories to exclude |

### Using the Config File

```bash
asnotes-publish --config ./asnotes-publish.json
```

CLI flags override config values. A minimal CI invocation is just the line above.

The converter stops with a message, and publishes nothing, when the config file has a key that is not a setting or a value of the wrong type (`"defaultPublic": "false"` is a string, not `false`), and when the command line has an option it does not know.

### Multi-Site Publishing

Publish multiple sites from one workspace by creating separate config files. The filename includes the input directory name:

| Input directory | Config filename |
|---|---|
| Notes root | `asnotes-publish.json` |
| `./docs` | `asnotes-publish.docs.json` |
| `./blog` | `asnotes-publish.blog.json` |
| `./guides/blog` (a second folder named `blog`) | `asnotes-publish.guides-blog.json` |

Build each separately:

```bash
asnotes-publish --config ./asnotes-publish.docs.json
asnotes-publish --config ./asnotes-publish.blog.json
```

The VS Code extension discovers all config files and shows a picker when multiple exist.

## VS Code Integration

### Setup Wizard

Run **AS Notes: Publish to HTML** with no existing config to launch the wizard:

1. **Template set** -- tailwind (modern, auto light/dark) or github (classic)
2. **Input directory** -- notes root or a subdirectory
3. **Output directory** -- where to write HTML
4. **Base URL** -- path prefix for deployed site
5. **Default public** -- publish all pages by default?
6. **Default assets** -- copy images and files?
7. **Layout** -- docs, blog, or minimal
8. **Theme** -- available themes depend on chosen template set
9. **Site title** -- text shown in the header navbar (leave empty for icon only)

Default themes, layouts, and includes directories are created automatically.

Settings are saved to the appropriate config file. Subsequent runs skip the wizard.

### Reconfigure

Run **AS Notes: Configure Publish Settings** to change settings without building.

## CLI Reference

```
asnotes-publish --input <dir> --output <dir> [options]
asnotes-publish --config <file> [options]

Options:
  --config <file>           Load settings from a JSON config file
  --stylesheet <url|file>   Add a stylesheet (repeatable)
  --asset <file>            Copy a file to output (repeatable)
  --default-public          Treat all pages as public unless public: false
  --default-assets          Copy referenced assets unless assets: false
  --layout <name>           Layout: docs, blog, minimal (default: docs)
  --layouts <path>          Custom layout templates directory
  --includes <path>         Custom includes directory (header, footer, icon)
  --theme <name>            Built-in theme: default, dark
  --themes <path>           Custom theme CSS directory
  --retina                  Enable retina image sizing (on by default)
  --no-retina               Disable retina image sizing
  --base-url <prefix>       URL path prefix for links and assets
  --include-drafts          Include pages with draft: true
  --exclude <dirname>       Exclude a directory (repeatable)
  --static-dir <dirname>    Static pages directory (default: static)
  --site-title <text>       Site title shown in the header
  --help                    Show the options
```

CLI flags override config file values. Default excluded directories: `templates`, `node_modules`.

### Config to CLI Mapping

| Config field | CLI flag |
|---|---|
| `inputDir` | `--input` |
| `outputDir` | `--output` |
| `defaultPublic` | `--default-public` |
| `defaultAssets` | `--default-assets` |
| `layout` | `--layout` |
| `layouts` | `--layouts` |
| `includes` | `--includes` |
| `theme` | `--theme` |
| `retina` | `--retina` / `--no-retina` |
| `baseUrl` | `--base-url` |
| `includeDrafts` | `--include-drafts` |
| `stylesheets` | `--stylesheet` (repeatable) |
| `exclude` | `--exclude` (repeatable) |
| `staticDir` | `--static-dir` |
| `siteTitle` | `--site-title` |

## Deploying

All examples below assume a publish config file in your repository. The wizard creates one for you, or you can write it by hand:

```json
{
    "inputDir": "./docs",
    "outputDir": "./docs-publish",
    "defaultPublic": true,
    "defaultAssets": true,
    "layout": "docs",
    "theme": "default"
}
```

The `outputDir` must match the publish/artifact path in your deploy config.

### GitHub Pages

1. Go to **Settings > Pages** and set the source to **GitHub Actions**
2. Add `.github/workflows/pages.yml`:

```yaml
name: Deploy to GitHub Pages

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pages: write
      id-token: write
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - run: npx @appsoftwareltd/asnotes-publish --config ./asnotes-publish.json
      - uses: actions/upload-pages-artifact@v3
        with:
          path: docs-publish
      - id: deployment
        uses: actions/deploy-pages@v4
```

### Netlify

Add `netlify.toml` to your repo root:

```toml
[build]
  command = "npx asnotes-publish --config ./asnotes-publish.json"
  publish = "docs-publish"

[build.environment]
  NODE_VERSION = "20"
```

Connect your repository in Netlify. No `--base-url` needed.

### Vercel

Add `vercel.json` to your repo root:

```json
{
    "buildCommand": "npx asnotes-publish --config ./asnotes-publish.json",
    "outputDirectory": "docs-publish",
    "framework": null
}
```

Import your repository in Vercel.

### Cloudflare Pages

1. Go to **Compute > Workers & Pages > Create application > Pages > Connect to Git**
2. Set the build command to `npx @appsoftwareltd/asnotes-publish --config ./asnotes-publish.json`
3. Set the root directory to match the relative path of your AS Notes managed directory (this may be the root of your repository or a subdirectory depending on your initial configuration).
4. Add a `NODE_VERSION = 20` environment variable

If your config file is in a subdirectory, set the **Root directory** to that subdirectory. All relative paths in the config resolve from the root directory.

![Cloudflare AS Notes configuration](../assets/images/cloudflare-pages-configuration.png)

#### Multiple Sites on Cloudflare Pages

To deploy multiple publish configs (e.g. docs and a blog) from the same AS Notes managed directory, use Wrangler environments. Each environment gets its own Cloudflare Workers deployment with a separate asset directory.

Add a `wrangler.jsonc` to your AS Notes managed directory:

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-project",
  "compatibility_date": "2026-05-08",
  "compatibility_flags": ["nodejs_compat"],
  "env": {
    "docs": {
      "name": "my-project-docs",
      "assets": {
        "directory": "docs-publish"
      }
    },
    "blog": {
      "name": "my-project-blog",
      "assets": {
        "directory": "blog-publish"
      }
    }
  }
}
```

Build both sites, then deploy each with its environment flag, or use these commands in automatic build and deploy settings in your Cloudflare Workers and Pages configuration:

```bash
npx asnotes-publish --config ./asnotes-publish.docs.json
npx asnotes-publish --config ./asnotes-publish.blog.json
wrangler deploy --env docs   # → my-project-docs.workers.dev
wrangler deploy --env blog   # → my-project-blog.workers.dev
```

Each environment creates an independent deployment. You can bind custom domains to each in the Cloudflare dashboard.

## HTML Structure Reference

The `docs` layout produces this structure:

```html
<body>
  <header><!-- header.html contents --></header>
  <nav class="site-nav">
    <ul>
      <li><a href="index.html">Home</a></li>
      <li class="nav-current"><a href="my-page.html">My Page</a></li>
    </ul>
  </nav>
  <article class="markdown-body">
    <nav class="toc">
      <details open>
        <summary>Contents</summary>
        <ul><li><a href="#section">Section</a></li></ul>
      </details>
    </nav>
    <!-- rendered markdown -->
  </article>
  <footer><!-- footer.html contents --></footer>
</body>
```

Key CSS classes:

| Class | Element | Description |
|---|---|---|
| `site-header` | `<div>` | Header partial wrapper |
| `site-footer` | `<div>` | Footer partial wrapper |
| `site-nav` | `<nav>` | Navigation sidebar |
| `nav-current` | `<li>` | Active page in nav |
| `markdown-body` | `<article>` | Content area (docs layout) |
| `blog-post` | `<article>` | Content area (blog layout) |
| `blog-home-link` | `<nav>` | Back-to-index link (blog posts) |
| `post-title` | `<h1>` | Post title (blog layout) |
| `blog-recent` | `<section>` | Recent posts section on blog index |
| `blog-cards` | `<div>` | Card grid container for recent posts |
| `blog-card` | `<div>` | Individual post card (title, date, excerpt) |
| `blog-card-meta` | `<div>` | Date/metadata inside a card |
| `blog-card-excerpt` | `<p>` | Excerpt text inside a card |
| `blog-year-posts` | `<section>` | Year group section on blog index |
| `blog-post-list` | `<ul>` | Compact date + title post list |
| `blog-archives` | `<section>` | Archive section on blog index |
| `toc` | `<nav>` | Table of contents |
| `page-date` | `<time>` | Date display |
| `retina` | `<img>` | Retina image |
| `site-icon` | `<img>` | Raster site icon (SVG icons are inlined) |
