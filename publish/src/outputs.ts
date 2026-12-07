import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PublishError } from './args.js';

interface PlannedFile {
    /** Path under the output folder, with `/` between its parts. */
    path: string;
    /** What the file is made from, for messages: a page's path, `sitemap`, `--asset logo.png`. */
    source: string;
    content?: string;
    copyFrom?: string;
}

/**
 * Every file a run will write, by its path under the output folder.
 *
 * A run plans all of its files here and writes none until the whole site has been made. A
 * fault while reading, checking or rendering then leaves the output folder as it was, and two
 * sources can never be written to one path: the plan holds one file for each path, compared
 * without regard to case, as the file systems of Windows and macOS compare them.
 */
export class OutputPlan {
    private readonly files = new Map<string, PlannedFile>();
    /** The folders the planned files are in, so a file cannot take the name of a folder. */
    private readonly folders = new Set<string>();

    private static key(relPath: string): string {
        return relPath.toLowerCase();
    }

    private static normalise(relPath: string): string {
        const parts = relPath.split(/[\\/]+/).filter(part => part !== '' && part !== '.');
        if (parts.length === 0 || parts.includes('..')) {
            throw new Error(`Not a path inside the output folder: "${relPath}"`);
        }
        return parts.join('/');
    }

    /** The source that holds a path, or a folder of it, if any. */
    private holder(relPath: string): string | undefined {
        const key = OutputPlan.key(relPath);
        const file = this.files.get(key);
        if (file) return file.source;
        if (this.folders.has(key)) return 'a folder of other files';
        const parts = key.split('/');
        for (let i = 1; i < parts.length; i++) {
            const above = this.files.get(parts.slice(0, i).join('/'));
            if (above) return above.source;
        }
        return undefined;
    }

    /** Whether nothing is planned at a path. */
    isFree(relPath: string): boolean {
        return this.holder(OutputPlan.normalise(relPath)) === undefined;
    }

    /**
     * Plan a file, and return the path it will be written to.
     *
     * A source may plan the same path again, which replaces what it planned. When another
     * source holds the path:
     * - `rename` plans the file under a path of its own, the name with a hash of the source
     *   after it, and returns that path;
     * - `skip` plans nothing and returns null: the file that is there stands;
     * - `fail` throws. It is for paths that links were already made to.
     */
    add(relPath: string, source: string, file: { content: string } | { copyFrom: string }, onConflict: 'rename' | 'skip' | 'fail' = 'fail'): string | null {
        let target = OutputPlan.normalise(relPath);
        const existing = this.files.get(OutputPlan.key(target));
        if (!existing || existing.source !== source) {
            const holder = this.holder(target);
            if (holder !== undefined) {
                if (onConflict === 'skip') return null;
                if (onConflict === 'fail') {
                    throw new Error(`Two sources would be written to ${target}: ${holder} and ${source}`);
                }
                target = this.freePathFor(target, source);
            }
        }
        this.files.set(OutputPlan.key(target), { path: target, source, ...file });
        const parts = OutputPlan.key(target).split('/');
        for (let i = 1; i < parts.length; i++) {
            this.folders.add(parts.slice(0, i).join('/'));
        }
        return target;
    }

    /** A path nothing holds: the wanted one with a hash of the source before its extension. */
    private freePathFor(wanted: string, source: string): string {
        const slash = wanted.lastIndexOf('/');
        const folder = wanted.slice(0, slash + 1);
        const name = wanted.slice(slash + 1);
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const extension = dot > 0 ? name.slice(dot) : '';
        for (let n = 0; ; n++) {
            const hash = createHash('sha256').update(n ? `${source}#${n}` : source).digest('hex').slice(0, 8);
            const candidate = `${folder}${stem}-${hash}${extension}`;
            if (this.holder(candidate) === undefined) return candidate;
        }
    }

    /** The planned paths, in the order they were planned. */
    paths(): string[] {
        return [...this.files.values()].map(file => file.path);
    }

    /**
     * Replace the output folder with the planned files. This is the one step of a run that
     * removes anything, and it comes after every check and every page has been rendered.
     */
    commit(outputDir: string): void {
        if (fs.existsSync(outputDir)) {
            fs.rmSync(outputDir, { recursive: true, force: true });
        }
        fs.mkdirSync(outputDir, { recursive: true });
        for (const file of this.files.values()) {
            const destination = path.join(outputDir, ...file.path.split('/'));
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            if (file.copyFrom !== undefined) {
                fs.copyFileSync(file.copyFrom, destination);
            } else {
                fs.writeFileSync(destination, file.content ?? '', 'utf-8');
            }
        }
    }
}

/** A path with its symbolic links resolved, as far as it exists. */
function realPath(target: string): string {
    let existing = path.resolve(target);
    const rest: string[] = [];
    while (!fs.existsSync(existing)) {
        const parent = path.dirname(existing);
        if (parent === existing) break;
        rest.unshift(path.basename(existing));
        existing = parent;
    }
    return path.join(fs.realpathSync.native(existing), ...rest);
}

/** Whether `inner` is a folder somewhere under `outer`. */
export function isInside(inner: string, outer: string): boolean {
    const relative = path.relative(outer, inner);
    return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/** The three files every publish writes at the top of its output. */
const OUTPUT_FILES = ['index.html', 'sitemap.xml', 'feed.xml'];

/**
 * Stop a run whose output folder must not be emptied. Publishing replaces the whole output
 * folder, so it is refused when emptying it could delete notes:
 * - the output folder is the input folder, or holds it;
 * - the output folder is inside the input folder, exists, and is neither empty nor a site
 *   published before (one with `index.html`, `sitemap.xml` and `feed.xml`).
 *
 * @throws PublishError naming the folders and what to do.
 */
export function checkFolders(input: string, output: string): void {
    if (!fs.existsSync(input) || !fs.statSync(input).isDirectory()) {
        throw new PublishError(`Input folder not found: ${input}`);
    }
    if (fs.existsSync(output) && !fs.statSync(output).isDirectory()) {
        throw new PublishError(`The output path is a file, not a folder: ${output}`);
    }
    const realInput = realPath(input);
    const realOutput = realPath(output);
    const emptied = 'Publishing empties the output folder before it writes the site, which would delete the notes. Nothing was changed. Choose an output folder outside the notes, or a new folder inside them.';
    if (realInput === realOutput) {
        throw new PublishError(`The output folder is the input folder: ${output}\n${emptied}`);
    }
    if (isInside(realInput, realOutput)) {
        throw new PublishError(`The input folder (${input}) is inside the output folder (${output}).\n${emptied}`);
    }
    if (isInside(realOutput, realInput) && fs.existsSync(output)) {
        const entries = fs.readdirSync(output);
        const publishedBefore = OUTPUT_FILES.every(name => entries.includes(name));
        if (entries.length > 0 && !publishedBefore) {
            throw new PublishError(
                `The output folder (${output}) is inside the input folder and holds files that are not a published site.\n`
                + 'Publishing empties the output folder before it writes the site. Nothing was changed. Choose an empty or new folder, or one that holds a site published before.',
            );
        }
    }
}

/** Whether a folder is the output folder, which a scan of the input must not read as notes. */
export function isSameFolder(a: string, b: string): boolean {
    return realPath(a) === realPath(b);
}
