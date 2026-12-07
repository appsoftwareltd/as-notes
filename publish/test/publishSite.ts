import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** The publisher as a person runs it. `buildBeforeTests.ts` builds it before the tests start. */
export const CLI = path.resolve(__dirname, '..', 'dist', 'convert.js');

export interface PublishedSite {
    /** The exit code of the run */
    status: number;
    /** What the run printed: the log, then the errors */
    stdout: string;
    stderr: string;
    /** Every file of the output folder by its path with `/`, as text */
    files: Map<string, string>;
    /** The folder that holds `notes` (the input) and `site` (the output) */
    dir: string;
    input: string;
    output: string;
}

/** Every file under a folder by its path relative to it, with `/` between its parts. */
export function readTree(root: string): Map<string, string> {
    const files = new Map<string, string>();
    const walk = (dir: string, prefix: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(path.join(dir, entry.name), relative);
            else files.set(relative, fs.readFileSync(path.join(dir, entry.name), 'utf-8'));
        }
    };
    if (fs.existsSync(root)) walk(root, '');
    return files;
}

/** Write files, given by their paths with `/`, under a folder. */
export function writeTree(root: string, files: Record<string, string | Buffer>): void {
    for (const [relative, content] of Object.entries(files)) {
        const target = path.join(root, ...relative.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }
}

/** Run the publisher with the given arguments. It never throws for a run that fails: read `status`. */
export function runCli(args: string[], cwd?: string): { status: number; stdout: string; stderr: string } {
    const run = spawnSync('node', [CLI, ...args], { encoding: 'utf-8', timeout: 30_000, cwd });
    if (run.error) throw run.error;
    return { status: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

/**
 * Publish made-up notes from a new temporary folder and read the site back.
 *
 * @param notes - The files of the input folder, by path.
 * @param args - Arguments after `--input <notes> --output <site>`.
 * @param before - Files to put in the output folder before the run, to see what a run leaves of them.
 */
export function publishSite(notes: Record<string, string | Buffer>, args: string[] = [], before: Record<string, string> = {}): PublishedSite {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-publish-test-'));
    const input = path.join(dir, 'notes');
    const output = path.join(dir, 'site');
    fs.mkdirSync(input);
    writeTree(input, notes);
    writeTree(output, before);
    const run = runCli(['--input', input, '--output', output, ...args]);
    return { ...run, files: readTree(output), dir, input, output };
}

/** Remove the temporary folder of a published site. */
export function discard(site: { dir: string }): void {
    fs.rmSync(site.dir, { recursive: true, force: true });
}

/** A minimal valid PNG file of the given size. */
export function png(width: number, height: number): Buffer {
    const chunk = (type: string, data: Buffer): Buffer => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length, 0);
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        let crc = 0xffffffff;
        for (const byte of body) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
        const sum = Buffer.alloc(4);
        sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
        return Buffer.concat([length, body, sum]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', Buffer.from([0x08, 0xd7, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01])),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}
