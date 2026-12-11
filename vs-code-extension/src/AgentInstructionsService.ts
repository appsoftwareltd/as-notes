import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
    AGENTS_MD_FILE,
    CLAUDE_MD_FILE,
    FORMAT_DOCUMENT_FILE,
    buildAgentsSection,
    buildFormatDocument,
    planClaudeFile,
    planSection,
    type FileOutcome,
    type SectionPlan,
} from './AgentInstructions.js';

/**
 * Writes the files AS Notes keeps for coding agents into a workspace, and takes them out
 * again. `AgentInstructions` decides the text; this reads and writes the disk. No VS Code API,
 * so it runs in a unit test against a temporary folder.
 *
 * `AGENTS.md` and `CLAUDE.md` are the person's files. A write here:
 *
 * - happens only when the text differs, so a workspace that is up to date gets no new
 *   modification time and no change for git to show;
 * - replaces the file in one step (a temporary file beside it, then a rename), so another
 *   program never reads half a file;
 * - is dropped when the file no longer holds what was read: the next load tries again;
 * - goes through a symbolic link only when the link stays inside the notes folder.
 *
 * A file that cannot be read or written throws, with its path. The caller reports it.
 */

export interface AgentInstructionsTarget {
    /** The AS Notes root: where `AGENTS.md` and `CLAUDE.md` go. */
    readonly notesRoot: string;
    /** The `.asnotes/` folder: where the detailed document goes. */
    readonly asnotesDir: string;
    /** The text of the detailed document, as shipped with the extension. */
    readonly formatBody: string;
    /** Whether an editor holds unsaved changes to a file. Such a file is not written under it. */
    readonly hasUnsavedChanges?: (absolutePath: string) => boolean;
}

export interface AgentInstructionsOutcome {
    readonly format: FileOutcome;
    readonly agents: FileOutcome;
    readonly claude: FileOutcome;
}

/**
 * Makes the workspace hold the detailed document, the section of `AGENTS.md` and the import in
 * `CLAUDE.md`. The document is written first, so the section never points at a missing file,
 * and `AGENTS.md` before `CLAUDE.md`, so the import never does either.
 */
export function ensureAgentInstructions(target: AgentInstructionsTarget): AgentInstructionsOutcome {
    const agentsFile = path.join(target.notesRoot, AGENTS_MD_FILE);
    const claudeFile = path.join(target.notesRoot, CLAUDE_MD_FILE);
    const formatFile = path.join(target.asnotesDir, FORMAT_DOCUMENT_FILE);
    const document = buildFormatDocument(target.formatBody);

    const format = applyTo(formatFile, target, existing => (existing === document ? { kind: 'unchanged' } : { kind: 'write', text: document }));
    const agents = applyTo(agentsFile, target, existing => planSection(existing, buildAgentsSection()));
    const claude = isSameFile(claudeFile, agentsFile) ? 'same-file' : applyTo(claudeFile, target, planClaudeFile);
    return { format, agents, claude };
}

/**
 * Takes out what `ensureAgentInstructions` wrote: the two sections, and the document. A file
 * left with nothing in it is deleted; a file a person wrote in keeps their text.
 */
export function removeAgentInstructions(target: Omit<AgentInstructionsTarget, 'formatBody'>): AgentInstructionsOutcome {
    const agentsFile = path.join(target.notesRoot, AGENTS_MD_FILE);
    const claudeFile = path.join(target.notesRoot, CLAUDE_MD_FILE);
    const formatFile = path.join(target.asnotesDir, FORMAT_DOCUMENT_FILE);

    const sameFile = isSameFile(claudeFile, agentsFile);
    const claude = sameFile ? 'same-file' : applyTo(claudeFile, target, existing => planSection(existing, null));
    const agents = applyTo(agentsFile, target, existing => planSection(existing, null));
    const format = applyTo(formatFile, target, existing => (existing === null ? { kind: 'unchanged' } : { kind: 'delete' }));
    return { format, agents, claude };
}

// ── One file ───────────────────────────────────────────────────────────────

/** Reads a file, asks `plan` what it should hold, and carries the answer out. */
function applyTo(
    file: string,
    target: Omit<AgentInstructionsTarget, 'formatBody'>,
    plan: (existing: string | null) => SectionPlan,
): FileOutcome {
    const real = realFileFor(file, target.notesRoot);
    if (real === null) { return 'outside'; }

    const existing = readText(real);
    if (existing === NOT_TEXT) { return 'not-text'; }

    const wanted = plan(existing);
    if (wanted.kind === 'unchanged') { return 'unchanged'; }
    if (wanted.kind === 'damaged') { return 'damaged'; }
    if (target.hasUnsavedChanges?.(file) || (real !== file && target.hasUnsavedChanges?.(real))) { return 'unsaved'; }

    if (wanted.kind === 'delete') {
        return deleteFileIfUnchanged(real, existing) ? 'removed' : 'changed';
    }
    if (!replaceFileIfUnchanged(real, existing, wanted.text)) { return 'changed'; }
    return existing === null ? 'created' : 'updated';
}

/**
 * The file a name stands for: the name itself, or where a symbolic link leads. Null when the
 * link leads out of the notes folder or to nothing: that file is shared with something else,
 * or is not there to write.
 */
function realFileFor(file: string, notesRoot: string): string | null {
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(file);
    } catch (err) {
        if (isMissing(err)) { return file; }
        throw withPath(err, file);
    }
    if (stat.isDirectory()) {
        throw new Error(`${file} is a folder, so AS Notes cannot write the file of that name`);
    }
    if (!stat.isSymbolicLink()) { return file; }

    let real: string;
    let realRoot: string;
    try {
        real = fs.realpathSync(file);
        realRoot = fs.realpathSync(notesRoot);
    } catch (err) {
        if (isMissing(err)) { return null; }
        throw withPath(err, file);
    }
    return real.startsWith(realRoot + path.sep) ? real : null;
}

/** Whether two names are one file on disk. False when either is missing. */
function isSameFile(a: string, b: string): boolean {
    try {
        return fs.realpathSync(a) === fs.realpathSync(b);
    } catch (err) {
        if (isMissing(err)) { return false; }
        throw withPath(err, a);
    }
}

const NOT_TEXT = Symbol('not UTF-8 text');

/** A file's text, null when there is no file, or `NOT_TEXT` when its bytes are not UTF-8. */
function readText(file: string): string | null | typeof NOT_TEXT {
    let bytes: Buffer;
    try {
        bytes = fs.readFileSync(file);
    } catch (err) {
        if (isMissing(err)) { return null; }
        throw withPath(err, file);
    }
    const text = bytes.toString('utf-8');
    // Bytes that are not UTF-8 decode to replacement characters, and would be written back as
    // those: a UTF-16 file, as some shells write, would be destroyed.
    return Buffer.from(text, 'utf-8').equals(bytes) ? text : NOT_TEXT;
}

/**
 * Replaces a file's text in one step, unless the file no longer holds `expected` (null: no
 * file). Returns whether it wrote.
 *
 * The new text goes into a temporary file beside the target, which then takes the target's
 * name, so a reader sees the old file or the new one and never part of one. A file that was
 * not there is made with a hard link, which fails when the name has been taken meanwhile.
 *
 * Between the comparison and the rename there is still a moment in which another program's
 * write is replaced. No lock is shared with other programs, so it cannot be closed from here.
 */
export function replaceFileIfUnchanged(file: string, expected: string | null, text: string): boolean {
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(temporary, text, { encoding: 'utf-8', flag: 'wx' });
        if (readText(file) !== expected) { return false; }

        if (expected === null) {
            try {
                fs.linkSync(temporary, file);
                return true;
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code === 'EEXIST') { return false; }
                // A file system without hard links: fall through to the rename.
            }
        } else {
            fs.chmodSync(temporary, fs.statSync(file).mode);
        }
        fs.renameSync(temporary, file);
        return true;
    } catch (err) {
        throw withPath(err, file);
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

/** Deletes a file, unless it no longer holds `expected`. Returns whether it deleted. */
function deleteFileIfUnchanged(file: string, expected: string | null): boolean {
    if (readText(file) !== expected) { return false; }
    try {
        fs.rmSync(file);
        return true;
    } catch (err) {
        if (isMissing(err)) { return false; }
        throw withPath(err, file);
    }
}

function isMissing(err: unknown): boolean {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
}

/** An error that names the file it is about, for the log and for the person. */
function withPath(err: unknown, file: string): Error {
    const message = err instanceof Error ? err.message : String(err);
    return message.includes(file) ? (err as Error) : new Error(`${file}: ${message}`, { cause: err });
}
