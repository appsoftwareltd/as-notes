import * as fs from 'fs';
import * as path from 'path';
import { escapeHtml, unescapeHtml } from './html.js';

export interface AssetRef {
    /** The src attribute as it is in the HTML: escaped and percent-encoded */
    originalRef: string;
    /** Resolved path relative to output root (used for both HTML rewriting and copy destination) */
    outputRelPath: string;
    /** Absolute source path on disk */
    absSource: string;
    /** The `?query` and `#fragment` after the path, as written. They are kept in the rewritten address. */
    suffix: string;
}

/**
 * Whether a reference names a file beside the page. An address with a scheme (`https:`,
 * `data:`, `mailto:`), one that starts with `//` (another host) and a bare `#fragment` are
 * not files. A single letter before a colon is a Windows drive, not a scheme.
 */
export function isLocalRef(src: string): boolean {
    return src !== '' && !/^([a-z][a-z0-9+.-]+:|\/\/|#)/i.test(src);
}

/**
 * A percent-encoded path as the file name it stands for. Text that is not an encoding, as in
 * `50%.png`, is the name itself, and so is text that would decode to a NUL character, which no
 * file name holds.
 */
function decodePath(encoded: string): string {
    try {
        const decoded = decodeURIComponent(encoded);
        return decoded.includes('\0') ? encoded : decoded;
    } catch {
        return encoded;
    }
}

function isFile(filePath: string): boolean {
    return fs.statSync(filePath, { throwIfNoEntry: false })?.isFile() === true;
}

/** A path under the output root as an address: each part percent-encoded, so `&`, `#`, `"` and spaces in a file name stay part of the name. */
export function encodePath(outputRelPath: string): string {
    return outputRelPath.split('/').map(encodeURIComponent).join('/');
}

/**
 * Where a local reference, written in a page, leads: the file on disk and its place in the output.
 *
 * @param ref - The reference as written: percent-encoded or not, perhaps with a `?query` or `#fragment`.
 * @param pageRelativePath - The page's path relative to `inputDir`.
 */
export function resolveAsset(ref: string, pageRelativePath: string, inputDir: string): Omit<AssetRef, 'originalRef'> {
    // Resolve absolute source path from the page's directory within the input dir
    const pageDir = path.dirname(path.join(inputDir, pageRelativePath));
    const cut = ref.search(/[?#]/);
    let absSource = path.resolve(pageDir, decodePath(cut === -1 ? ref : ref.slice(0, cut)));
    let suffix = cut === -1 ? '' : ref.slice(cut);
    // A file whose own name holds "#" or "?", written without encoding
    if (suffix && !isFile(absSource)) {
        const whole = path.resolve(pageDir, decodePath(ref));
        if (isFile(whole)) {
            absSource = whole;
            suffix = '';
        }
    }

    // Compute output-relative path
    const relToInput = path.relative(inputDir, absSource);
    let outputRelPath: string;
    if (!relToInput.startsWith('..')) {
        // Asset is within the input directory
        outputRelPath = relToInput.split(path.sep).join('/');
    } else {
        // Asset is outside the input directory: strip leading ../ segments
        const normalized = relToInput.split(path.sep).join('/');
        outputRelPath = normalized.replace(/^(\.\.\/)+/, '');
    }
    return { outputRelPath, absSource, suffix };
}

/**
 * Extract image/asset references from rendered HTML, resolving paths relative to
 * the page's source location. Returns resolved refs suitable for path rewriting and copying.
 */
export function discoverAssetRefs(html: string, pageRelativePath: string, inputDir: string): AssetRef[] {
    const refs: AssetRef[] = [];
    const imgRegex = /<img[^>]+src="([^"]+)"/gi;
    let match: RegExpExecArray | null;
    while ((match = imgRegex.exec(html)) !== null) {
        // The attribute is escaped for HTML: "a&amp;b.png" is the file "a&b.png"
        const src = unescapeHtml(match[1]!);
        // Skip addresses that are not files beside the page
        if (!isLocalRef(src)) {
            continue;
        }
        refs.push({ originalRef: match[1]!, ...resolveAsset(src, pageRelativePath, inputDir) });
    }
    return refs;
}

/**
 * Rewrite asset src attributes in HTML to use resolved output-relative paths.
 *
 * The new address is written encoded and escaped. Written as the decoded file name, a name
 * that holds `"` closed the attribute and the rest of the name became attributes of its own.
 *
 * @param link - Turns an encoded path under the output root into the address a page uses for it.
 */
export function rewriteAssetPaths(html: string, refs: AssetRef[], link: (encodedPath: string) => string): string {
    const addresses = new Map<string, string>();
    for (const ref of refs) {
        addresses.set(ref.originalRef, escapeHtml(link(encodePath(ref.outputRelPath)) + ref.suffix));
    }
    // One pass over the page, so an address written here is never taken for a reference and rewritten again
    return html.replace(/(<img[^>]+src=")([^"]+)(")/gi, (tag, before: string, src: string, after: string) => {
        const address = addresses.get(src);
        return address === undefined ? tag : before + address + after;
    });
}
