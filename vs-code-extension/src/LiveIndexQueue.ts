/**
 * Runs a job for a file once it has been left alone for `delayMs`. Each file has its own timer,
 * so an edit to one file never drops the job of another (a workspace edit changes several at
 * once). Deleting or renaming a file cancels its job, whether it is waiting or has started.
 *
 * Modelled in spec/live-index.
 */
export class LiveIndexQueue {
    private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly running = new Set<{ key: string; cancelled: boolean }>();

    constructor(private readonly delayMs: number) { }

    /**
     * Run `job` for `key` after the delay, in place of a job still waiting for it. The job is
     * given `isCancelled`, to ask after each await and before it writes.
     */
    schedule(key: string, job: (isCancelled: () => boolean) => void | Promise<void>): void {
        clearTimeout(this.waiting.get(key));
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

    /** Cancel the jobs of the file `key`, and of every file under it when it is a folder. */
    cancel(key: string): void {
        const covers = (other: string) => other === key || other.startsWith(`${key}/`);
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
        for (const run of this.running) { run.cancelled = true; }
    }
}
