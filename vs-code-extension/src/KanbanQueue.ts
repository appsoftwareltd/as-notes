import type * as vscode from 'vscode';

/** What the card store does when the board config store renames or deletes a board's folder. */
export interface BoardFolderListener {
    boardRenamed(oldSlug: string, newSlug: string): void;
    boardDeleted(slug: string): void;
}

/**
 * The file operations of one kanban folder, one at a time.
 *
 * The card store and the board config store of a folder share one queue. Each operation reads
 * a file, waits, and writes: two at once could write a card into two lanes, write a card into a
 * board folder that was renamed a moment before, or save one board's settings into another's
 * file. An operation must not wait for another operation of the same queue.
 */
export class KanbanQueue {
    private static readonly byFolder = new Map<string, KanbanQueue>();

    /** The card store of the folder, told when a board's folder is renamed or deleted. */
    cards: BoardFolderListener | undefined;
    private last: Promise<void> = Promise.resolve();

    private static key(root: vscode.Uri): string {
        return `${root.scheme ?? ''}://${root.authority ?? ''}${root.path}`;
    }

    /** A new queue for the folder. The card store starts one when it is made. */
    static start(root: vscode.Uri): KanbanQueue {
        const queue = new KanbanQueue();
        KanbanQueue.byFolder.set(KanbanQueue.key(root), queue);
        return queue;
    }

    /** The folder's queue, started if there is none. */
    static of(root: vscode.Uri): KanbanQueue {
        return KanbanQueue.byFolder.get(KanbanQueue.key(root)) ?? KanbanQueue.start(root);
    }

    /** Run `operation` after every operation asked for before it, whether those succeed or fail. */
    run<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.last.then(operation);
        this.last = result.then(() => undefined, () => undefined);
        return result;
    }
}

/** Whether a file system error says the file or folder is not there. */
export function isNotFound(err: unknown): boolean {
    const code = (err as { code?: unknown } | null)?.code;
    return code === 'FileNotFound' || code === 'EntryNotFound' || code === 'ENOENT';
}

/** An error as the log wants it: its stack, which names it and says where it came from. */
export function errorDetail(err: unknown): string {
    return err instanceof Error ? (err.stack ?? err.message) : String(err);
}

/** A failure whose message is written for the person using the board: what happened and what to do next. */
export class KanbanError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'KanbanError';
    }
}
