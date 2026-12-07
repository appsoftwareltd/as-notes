import type { LiveIndexJob, LiveIndexQueue } from './LiveIndexQueue.js';

/** The part of an open document the live index needs. */
export interface LiveDocument {
    uri: { toString(): string };
}

export interface LiveBufferIndexerDeps<D extends LiveDocument> {
    queue: Pick<LiveIndexQueue, 'schedule' | 'hold'>;
    /**
     * The rename tracker's two gates. While a rename is being applied, or a rename check is
     * pending on a document, its text must not be indexed: the tracker compares the document
     * with the index as it was before the edit to see what was renamed.
     */
    gates: { readonly isRenaming: boolean; hasPendingEdit(docKey: string): boolean };
    /** The document's path from the notes root: the queue's key for it. */
    keyOf(document: D): string;
    /** Whether the document's file is on disk. An editor outlives its file when it has unsaved text. */
    fileExists(document: D): Promise<boolean>;
    /**
     * Whether the document holds a complete wikilink the index does not have for its page yet.
     * Asked before the document is indexed, to decide whether completion needs a refresh.
     */
    hasNewCompleteWikilink(document: D): boolean;
    /** Index the document's text. False for a file the index must not hold. */
    indexBuffer(document: D): boolean;
    /** The document was indexed. */
    onIndexed(refreshCompletion: boolean): void;
    /** The job failed. */
    onError(err: unknown): void;
}

/**
 * Indexes the text of an edited document once it has been left alone for the queue's delay,
 * so links and tasks typed and not yet saved show in completion, backlinks, tasks and search.
 *
 * The job does not run while one of the rename tracker's gates is closed for the document. It
 * is then held in the queue, and runs after the queue is released: the gates only put the job
 * off. (It used to return, and the text typed was not indexed until the next edit or save.)
 *
 * Modelled in spec/live-index (`Fire`, `Apply`, `Release`).
 */
export class LiveBufferIndexer<D extends LiveDocument> {
    constructor(private readonly deps: LiveBufferIndexerDeps<D>) { }

    /** The document's text changed: index it once it has been left alone. */
    documentChanged(document: D): void {
        const key = this.deps.keyOf(document);
        const job: LiveIndexJob = async (isCancelled) => {
            try {
                await this.run(document, key, job, isCancelled);
            } catch (err) {
                this.deps.onError(err);
            }
        };
        this.deps.queue.schedule(key, job);
    }

    private gateClosed(document: D): boolean {
        return this.deps.gates.isRenaming || this.deps.gates.hasPendingEdit(document.uri.toString());
    }

    private async run(document: D, key: string, job: LiveIndexJob, isCancelled: () => boolean): Promise<void> {
        const { deps } = this;
        if (this.gateClosed(document)) {
            deps.queue.hold(key, job);
            return;
        }
        // An editor outlives its file when it has unsaved text: a deleted page must not come back.
        if (!(await deps.fileExists(document))) { return; }
        // The file may have been deleted or renamed during the await: then there is nothing to do.
        if (isCancelled()) { return; }
        // Or a rename check or a rename may have begun: then the job waits for it.
        if (this.gateClosed(document)) {
            deps.queue.hold(key, job);
            return;
        }

        const refreshCompletion = deps.hasNewCompleteWikilink(document);
        if (!deps.indexBuffer(document)) { return; }
        deps.onIndexed(refreshCompletion);
    }
}
