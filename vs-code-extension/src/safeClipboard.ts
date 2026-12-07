/**
 * Copy a secret to the clipboard and clear it after a configurable delay, when the safe locks
 * and when the window closes, but only if the clipboard still holds what we put there (so we
 * never wipe something the user copied afterwards).
 */

import * as vscode from 'vscode';
import { createHash } from 'crypto';

let clearTimer: NodeJS.Timeout | undefined;
/** A fingerprint of the secret that was copied last and may still be on the clipboard. Never the secret. */
let copied: string | undefined;

const fingerprint = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export async function copyEphemeral(value: string, label: string): Promise<void> {
    await vscode.env.clipboard.writeText(value);
    copied = fingerprint(value);

    const seconds = vscode.workspace
        .getConfiguration('as-notes.safe')
        .get<number>('clipboardClearSeconds', 30);

    if (clearTimer) {
        clearTimeout(clearTimer);
        clearTimer = undefined;
    }

    if (seconds > 0) {
        clearTimer = setTimeout(() => {
            clearTimer = undefined;
            // On a failure the fingerprint is kept: the lock or the closing window tries again
            clearCopied().catch((err) => console.error('AS Notes: could not clear the clipboard', err));
        }, seconds * 1000);
        void vscode.window.showInformationMessage(
            `AS Notes: ${label} copied to clipboard - clears in ${seconds}s.`,
        );
    } else {
        void vscode.window.showInformationMessage(`AS Notes: ${label} copied to clipboard.`);
    }
}

/**
 * Clear the clipboard if it still holds the secret copied last. Called when the delay ends,
 * when the safe locks and when the window closes. Returns whether it cleared anything.
 */
export async function clearCopied(): Promise<boolean> {
    const expected = copied;
    if (expected === undefined) {
        return false;
    }
    if (fingerprint(await vscode.env.clipboard.readText()) !== expected) {
        // The person copied something else since: the secret is gone from the clipboard
        if (copied === expected) { copied = undefined; }
        return false;
    }
    await vscode.env.clipboard.writeText('');
    if (copied === expected) { copied = undefined; }
    if (clearTimer) {
        clearTimeout(clearTimer);
        clearTimer = undefined;
    }
    return true;
}
