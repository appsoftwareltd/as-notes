export type LiveIndexJob = (isCancelled: () => boolean) => void | Promise<void>;

/**
 * Runs a job for a file once it has been left alone for `delayMs`. Each file has its own timer,
 * so an edit to one file never drops the job of another (a workspace edit changes several at
 * once). Deleting or renaming a file cancels its job, whether it is waiting or has started.
 *
 * A job that finds it may not run yet (a rename check is pending on its file, or a rename is
 * being applied) is held, and `release` gives every held job a new timer: a job is put off,
 * never dropped.
 *
 * Modelled in spec/live-index.
 */
export class LiveIndexQueue {
    private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly running = new Set<{ key: string; cancelled: boolean }>();
    private readonly held = new Map<string, LiveIndexJob>();

    constructor(private readonly delayMs: number) { }

    /**
     * Run `job` for `key` after the delay, in place of a job still waiting for it. The job is
     * given `isCancelled`, to ask after each await and before it writes.
     */
    schedule(key: string, job: LiveIndexJob): void {
        clearTimeout(this.waiting.get(key));
        // The new job indexes the file as it then is, which covers what a held job would do.
        this.held.delete(key);
        this.waiting.set(key, setTimeout(async () => {
            this.waiting.delete(key);
            const run = { key, cancelled: false };
            this.running.add(run);
            try {
                await job(() => run.cancelled);
            } finally {
                this.running.delete(run);
            }
        }, this.delayMs));
    }

    /**
     * Keep `job` for the file `key` until `release`. A job calls this for itself when it finds
     * that it may not run yet, in place of giving up. A job held before it for the same file is
     * replaced, and so is this one by a later `schedule`.
     */
    hold(key: string, job: LiveIndexJob): void {
        this.held.set(key, job);
    }

    /** Give every held job a timer of its own, as if its file had just been edited. */
    release(): void {
        const held = [...this.held];
        this.held.clear();
        for (const [key, job] of held) { this.schedule(key, job); }
    }

    /** Cancel the jobs of the file `key`, and of every file under it when it is a folder. */
    cancel(key: string): void {
        const covers = (other: string) => other === key || other.startsWith(`${key}/`);
        for (const other of [...this.held.keys()]) {
            if (covers(other)) { this.held.delete(other); }
        }
        for (const [other, timer] of this.waiting) {
            if (!covers(other)) { continue; }
            clearTimeout(timer);
            this.waiting.delete(other);
        }
        for (const run of this.running) {
            if (covers(run.key)) { run.cancelled = true; }
        }
    }

    /** Cancel every job. */
    dispose(): void {
        for (const timer of this.waiting.values()) { clearTimeout(timer); }
        this.waiting.clear();
        this.held.clear();
        for (const run of this.running) { run.cancelled = true; }
    }
}
