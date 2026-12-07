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

/**
 * The name as a link may write it and still mean the same page: separators folded, and the
 * brackets of a link nested in it left out (`[[[[Plant]] Foods]]` names the page `Plant Foods`).
 */
function linkFolded(name: string): string {
    return separatorsFolded(name.replace(/\[\[|\]\]/g, ''));
}

/** Whether a page name is the home page's: `index` in any case. */
export function isIndexName(name: string): boolean {
    return name.toLowerCase() === 'index';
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
 * A link finds a page by its name in any case, or by its name with spaces, underscores and
 * hyphens taken as the same (`[[2026_03_01]]` finds `2026-03-01.md`) and the brackets of nested
 * links left out. It does not find a page whose name only slugifies to the same text: with
 * `C.md` alone, `[[C#]]` is a missing page.
 *
 * Every page has a file of its own. Pages whose names slugify to the same text share it out by
 * a fixed order: the plain slug goes to the page that loses nothing by slugifying ("C" before
 * "C++"), then to a page in `preferred` (the public ones), then by name. The others, and names
 * with no ASCII letter or digit, get a slug that ends in a hash of the name, which does not
 * change when other pages come and go. `index` is kept for the page of that name. Slugs in
 * `reserved` are files something else writes (a static page, say) and are given to no page.
 */
export class FileResolver {
    private readonly lookup: Map<string, string>;
    private readonly foldedLookup: Map<string, string>;
    private readonly missingTargets: Map<string, string>;
    private readonly slugs: Map<string, string>;
    private readonly takenSlugs: Set<string>;

    constructor(filenames: string[], preferred: ReadonlySet<string> = new Set(), reserved: Iterable<string> = []) {
        this.lookup = new Map();
        this.foldedLookup = new Map();
        this.missingTargets = new Map();
        this.slugs = new Map();
        this.takenSlugs = new Set(reserved);

        for (const filename of filenames) {
            const name = filename.replace(/\.md$/i, '');
            this.lookup.set(name.toLowerCase(), name);
        }

        const rank = (name: string) => (separatorsFolded(name) === slugify(name) ? 0 : 2) + (preferred.has(name) ? 0 : 1);
        const names = [...this.lookup.values()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
        for (const name of names) {
            const folded = linkFolded(name);
            if (folded && !this.foldedLookup.has(folded)) {
                this.foldedLookup.set(folded, name);
            }
            this.assignSlug(name);
        }
    }

    /** Give a name a slug no other name has. */
    private assignSlug(name: string): string {
        return this.assignSlugTo(name.toLowerCase(), name);
    }

    /** Give a key a slug nothing else has: the name's own slug if it is free, or that slug with a hash of the key. */
    private assignSlugTo(key: string, name: string): string {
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

    /**
     * The file for a second page that has the name of a page already listed (the same file name
     * in another folder). `distinct` is what tells the two apart, such as the page's path.
     */
    hrefForDuplicate(name: string, distinct: string): string {
        const key = `${name.toLowerCase()}\0${distinct}`;
        return (this.slugs.get(key) ?? this.assignSlugTo(key, name)) + '.html';
    }

    /** The listed page a link to `pageFileName` leads to, or undefined when there is none. */
    find(pageFileName: string): string | undefined {
        // Fallback: fold separators so that e.g. [[2026_03_01]] resolves to 2026-03-01.md
        return this.lookup.get(pageFileName.toLowerCase()) ?? this.foldedLookup.get(linkFolded(pageFileName));
    }

    resolve(pageFileName: string): string {
        const key = pageFileName.toLowerCase();
        const originalName = this.find(pageFileName);

        if (originalName) {
            return this.hrefFor(originalName);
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
            if (isIndexName(a.name)) return -1;
            if (isIndexName(b.name)) return 1;
            return a.name.localeCompare(b.name);
        });

        return entries;
    }
}
