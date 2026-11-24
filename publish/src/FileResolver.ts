import { createHash } from 'node:crypto';
import type { WikilinkResolverFn } from 'as-notes-common';

export function slugify(name: string): string {
    return name
        .toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/[^a-z0-9-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
}

/** The name with the differences slugify is meant to fold (case, spaces, underscores) folded, and nothing dropped. */
function separatorsFolded(name: string): string {
    return name.toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

export interface PageEntry {
    name: string;
    href: string;
    title?: string;
    order?: number;
    date?: string;
    description?: string;
    author?: string;
    image?: string;
    excerpt?: string;
}

/**
 * Flat-file wikilink resolver for HTML conversion.
 *
 * Builds a case-insensitive lookup map from markdown filenames to HTML hrefs.
 * Resolves wikilink page names to relative `.html` links.
 * Tracks missing targets so placeholder pages can be generated.
 *
 * Every page has a file of its own. Pages whose names slugify to the same text share it out by
 * a fixed order: the plain slug goes to the page that loses nothing by slugifying ("C" before
 * "C++"), then to a page in `preferred` (the public ones), then by name. The others, and names
 * with no ASCII letter or digit, get a slug that ends in a hash of the name, which does not
 * change when other pages come and go. `index` is kept for the page of that name.
 */
export class FileResolver {
    private readonly lookup: Map<string, string>;
    private readonly slugLookup: Map<string, string>;
    private readonly missingTargets: Map<string, string>;
    private readonly slugs: Map<string, string>;
    private readonly takenSlugs: Set<string>;

    constructor(filenames: string[], preferred: ReadonlySet<string> = new Set()) {
        this.lookup = new Map();
        this.slugLookup = new Map();
        this.missingTargets = new Map();
        this.slugs = new Map();
        this.takenSlugs = new Set();

        for (const filename of filenames) {
            const name = filename.replace(/\.md$/i, '');
            this.lookup.set(name.toLowerCase(), name);
        }

        const rank = (name: string) => (separatorsFolded(name) === slugify(name) ? 0 : 2) + (preferred.has(name) ? 0 : 1);
        const names = [...this.lookup.values()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
        for (const name of names) {
            const plain = slugify(name);
            if (plain && !this.slugLookup.has(plain)) {
                this.slugLookup.set(plain, name);
            }
            this.assignSlug(name);
        }
    }

    /** Give a name a slug no other name has. */
    private assignSlug(name: string): string {
        const key = name.toLowerCase();
        const plain = slugify(name);
        let slug = plain;
        for (let n = 0; !slug || this.takenSlugs.has(slug) || (slug === 'index' && key !== 'index'); n++) {
            const hash = createHash('sha256').update(n ? `${key}#${n}` : key).digest('hex').slice(0, 8);
            slug = `${plain || 'page'}-${hash}`;
        }
        this.takenSlugs.add(slug);
        this.slugs.set(key, slug);
        return slug;
    }

    private hrefFor(name: string): string {
        return (this.slugs.get(name.toLowerCase()) ?? this.assignSlug(name)) + '.html';
    }

    resolve(pageFileName: string): string {
        const key = pageFileName.toLowerCase();
        const originalName = this.lookup.get(key);

        if (originalName) {
            return this.hrefFor(originalName);
        }

        // Fallback: match by slug so that e.g. [[2026_03_01]] resolves to 2026-03-01.md
        const slugMatch = this.slugLookup.get(slugify(pageFileName));
        if (slugMatch) {
            return this.hrefFor(slugMatch);
        }

        // Track the missing target (deduplicate by lowercase key, keep first casing)
        if (!this.missingTargets.has(key)) {
            this.missingTargets.set(key, pageFileName);
        }

        return this.hrefFor(pageFileName);
    }

    createResolverFn(): WikilinkResolverFn {
        return (pageFileName: string, _env: Record<string, any>): string => {
            return this.resolve(pageFileName);
        };
    }

    getMissingTargets(): Set<string> {
        return new Set(this.missingTargets.values());
    }

    listPages(): PageEntry[] {
        const entries: PageEntry[] = [];

        for (const name of this.lookup.values()) {
            entries.push({
                name,
                href: this.hrefFor(name),
            });
        }

        // index first, then alphabetical
        entries.sort((a, b) => {
            if (a.name === 'index') return -1;
            if (b.name === 'index') return 1;
            return a.name.localeCompare(b.name);
        });

        return entries;
    }
}
