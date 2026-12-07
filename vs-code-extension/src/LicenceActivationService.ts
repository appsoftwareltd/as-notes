/**
 * LicenceActivationService -- handles licence activation using Ed25519
 * cryptographic offline verification, with background server notification
 * for tracking and revocation.
 *
 * ## Flow
 *
 *   1. User enters licence key (ASNO-XXXX-XXXX-...-XXXX).
 *   2. Extension verifies the Ed25519 signature locally (instant, offline).
 *   3. On success, state is persisted to SecretStorage and the user gets
 *      immediate access to Pro features.
 *   4. A background POST to the server records the activation for analytics
 *      and revocation tracking. Failure is non-blocking.
 *   5. A background check POSTs to the server to detect revocation, a week
 *      after the server last answered: at start-up when that is due, and on a
 *      timer while the extension runs.
 *   6. A key the server revoked is remembered as revoked until the server
 *      confirms it again.
 *
 * ## Migration
 *
 *   Old SecretStorage keys (activationToken, lastValidated) are cleaned
 *   up on first launch after upgrade via `migrateOldSecrets()`.
 */

import * as vscode from 'vscode';
import { verifyLicenceKey, type VerifyResult } from './SignedLicenceService.js';
import {
    defaultLicenceState,
    invalidLicenceState,
    type LicenceState,
    type LicenceProduct,
} from './LicenceService.js';

// ── Constants ──────────────────────────────────────────────────────────────

const SECRET_LICENCE_KEY = 'as-notes.licenceKey';
const SECRET_LICENCE_STATE = 'as-notes.licenceState';
const SECRET_LAST_SERVER_CHECK = 'as-notes.lastServerCheck';
/**
 * The key the server last reported as revoked. The key is still in the settings and still
 * verifies offline, so without this a revocation would last only until the next start.
 */
const SECRET_REVOKED_KEY = 'as-notes.revokedLicenceKey';

/** How often the server is asked whether the key was revoked: 7 days. */
export const SERVER_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

/** How long to wait before asking again after a check that got no answer: 1 hour. */
export const SERVER_CHECK_RETRY_MS = 60 * 60 * 1000;

/** Legacy keys from the JWT-based system -- cleaned up on migration. */
const LEGACY_SECRET_KEYS = [
    'as-notes.activationToken',
    'as-notes.lastValidated',
];

const DEFAULT_BASE_URL = 'https://www.asnotes.io';

// ── Base URL resolution ────────────────────────────────────────────────────

function getBaseUrl(): string {
    return process.env.AS_NOTES_LICENCE_SERVER_URL || DEFAULT_BASE_URL;
}

// ── Persisted state helpers ────────────────────────────────────────────────

async function persistLicenceState(
    secrets: vscode.SecretStorage,
    key: string,
    state: LicenceState,
): Promise<void> {
    await secrets.store(SECRET_LICENCE_KEY, key);
    await secrets.store(SECRET_LICENCE_STATE, JSON.stringify(state));
}

async function clearPersistedState(secrets: vscode.SecretStorage): Promise<void> {
    await secrets.delete(SECRET_LICENCE_KEY);
    await secrets.delete(SECRET_LICENCE_STATE);
    await secrets.delete(SECRET_LAST_SERVER_CHECK);
}

/**
 * Record that the server revoked `key`. It stays revoked, across restarts and with the server
 * out of reach, until the server confirms it again (see `activateLicenceKey`).
 */
async function persistRevocation(secrets: vscode.SecretStorage, key: string): Promise<void> {
    await clearPersistedState(secrets);
    await secrets.store(SECRET_REVOKED_KEY, key);
}

async function isRevoked(secrets: vscode.SecretStorage, key: string): Promise<boolean> {
    return (await secrets.get(SECRET_REVOKED_KEY)) === key;
}

async function loadPersistedState(secrets: vscode.SecretStorage): Promise<{
    key: string | undefined;
    state: LicenceState | undefined;
    lastServerCheck: number | undefined;
}> {
    const key = await secrets.get(SECRET_LICENCE_KEY);
    const stateStr = await secrets.get(SECRET_LICENCE_STATE);
    const lastCheckStr = await secrets.get(SECRET_LAST_SERVER_CHECK);

    return {
        key,
        state: stateStr ? JSON.parse(stateStr) as LicenceState : undefined,
        lastServerCheck: lastCheckStr ? parseInt(lastCheckStr, 10) : undefined,
    };
}

// ── Migration ──────────────────────────────────────────────────────────────

/**
 * Remove legacy SecretStorage keys from the JWT-based system.
 * Safe to call multiple times -- deleting a non-existent key is a no-op.
 */
export async function migrateOldSecrets(
    secrets: vscode.SecretStorage,
): Promise<void> {
    for (const key of LEGACY_SECRET_KEYS) {
        await secrets.delete(key);
    }
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Verify the licence key from VS Code settings on startup.
 *
 * Reads `as-notes.licenceKey` from configuration, verifies it
 * cryptographically (instant, offline), persists the result to
 * SecretStorage, and returns the derived LicenceState.
 *
 * This replaces `loadCachedLicenceState` -- instead of trusting a cached
 * SecretStorage value, the extension always re-derives state from the
 * canonical settings key. This eliminates race conditions with
 * SecretStorage async IPC and ensures old-format keys are immediately
 * rejected after upgrade.
 */
export async function verifyLicenceFromSettings(
    context: vscode.ExtensionContext,
): Promise<LicenceState> {
    const key = vscode.workspace.getConfiguration('as-notes').get<string>('licenceKey', '').trim();

    if (!key) {
        await clearPersistedState(context.secrets);
        return defaultLicenceState();
    }

    const result = verifyLicenceKey(key);
    if (!result.valid) {
        await clearPersistedState(context.secrets);
        return invalidLicenceState();
    }

    // A key the server revoked still verifies offline: it stays revoked.
    if (await isRevoked(context.secrets, result.key)) {
        await clearPersistedState(context.secrets);
        return invalidLicenceState();
    }

    const product = result.product as LicenceProduct;
    const state: LicenceState = { status: 'valid', product };
    await persistLicenceState(context.secrets, result.key, state);
    return state;
}

/**
 * Load the cached licence state from SecretStorage without any verification.
 * Used by periodic revocation checks. Returns defaultLicenceState() if
 * nothing is cached.
 */
export async function loadCachedLicenceState(
    context: vscode.ExtensionContext,
): Promise<LicenceState> {
    const persisted = await loadPersistedState(context.secrets);
    return persisted.state ?? defaultLicenceState();
}

/**
 * Activate a licence key: verify cryptographically, check the server for
 * revocation (with a short timeout), persist state, and return the result.
 *
 * Flow:
 *   1. Verify Ed25519 signature locally (instant, offline).
 *   2. If valid, POST the key as issued (not as typed) to the server with a 3-second timeout.
 *   3. If the server responds 403/404 (revoked/unknown), return invalid, and remember
 *      the key as revoked.
 *   4. If the server confirms (200), return valid, and forget a revocation of this key.
 *   5. If the server is unreachable or errors, return valid, unless the key is
 *      remembered as revoked: then it stays invalid.
 *
 * This ensures that revoked keys are caught immediately when online, while
 * offline activation still works via the cryptographic signature alone.
 */
export async function activateLicenceKey(
    key: string,
    context: vscode.ExtensionContext,
): Promise<LicenceState> {
    const trimmed = key.trim();

    // Not entered -- clear persisted state.
    if (!trimmed) {
        await clearPersistedState(context.secrets);
        return defaultLicenceState();
    }

    // Verify the key cryptographically (offline, instant).
    const result = verifyLicenceKey(trimmed);
    if (!result.valid) {
        await clearPersistedState(context.secrets);
        return invalidLicenceState();
    }

    // Check with the server (short timeout -- don't block the user long).
    const answer = await checkServerRevocationStatus(result.key, context);
    if (answer === 'revoked') {
        await persistRevocation(context.secrets, result.key);
        return invalidLicenceState();
    }
    if (answer === 'confirmed') {
        await context.secrets.delete(SECRET_REVOKED_KEY);
    } else if (await isRevoked(context.secrets, result.key)) {
        // No answer, and the server's last word on this key was that it is revoked.
        await clearPersistedState(context.secrets);
        return invalidLicenceState();
    }

    // Build and persist valid state.
    const product = result.product as LicenceProduct;
    const state: LicenceState = { status: 'valid', product };
    await persistLicenceState(context.secrets, result.key, state);

    return state;
}

/**
 * Periodic server check for revocation. `startRevocationChecks` calls this every 7 days.
 *
 * If the server reports the key as revoked, clears state, remembers the key as revoked and
 * returns an invalid LicenceState. If the server is unreachable, returns the
 * current cached state unchanged (optimistic).
 */
export async function checkServerForRevocation(
    context: vscode.ExtensionContext,
): Promise<LicenceState> {
    const persisted = await loadPersistedState(context.secrets);

    if (!persisted.key || !persisted.state || persisted.state.status !== 'valid') {
        return persisted.state ?? defaultLicenceState();
    }

    try {
        const baseUrl = getBaseUrl();
        const response = await fetch(`${baseUrl}/api/v1/licence/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                licenceKey: persisted.key,
                deviceId: vscode.env.machineId,
                deviceInfo: `VS Code ${vscode.version} / ${getOsPlatformLabel()}`,
            }),
            signal: AbortSignal.timeout(10_000),
        });

        // Record successful server contact.
        await context.secrets.store(SECRET_LAST_SERVER_CHECK, Date.now().toString());

        if (response.ok) {
            // Server confirmed -- keep current state.
            return persisted.state;
        }

        if (response.status === 403 || response.status === 404) {
            // Revoked or not found -- invalidate, and remember it.
            await persistRevocation(context.secrets, persisted.key);
            return invalidLicenceState();
        }

        // Other errors -- keep current state (optimistic).
        return persisted.state;
    } catch {
        // Server unreachable -- keep current state (optimistic).
        return persisted.state;
    }
}

// ── Server revocation check at activation ──────────────────────────────────

/**
 * POST to the server to check whether a key has been revoked.
 * Returns 'revoked' if the server explicitly reports the key as revoked (403/404),
 * 'confirmed' if it confirms the key (200), and 'unknown' if it is unreachable,
 * times out, or returns any other error -- offline-first, optimistic.
 *
 * Uses a short 3-second timeout so the user isn't blocked long.
 */
async function checkServerRevocationStatus(
    key: string,
    context: vscode.ExtensionContext,
): Promise<'revoked' | 'confirmed' | 'unknown'> {
    try {
        const baseUrl = getBaseUrl();
        const response = await fetch(`${baseUrl}/api/v1/licence/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                licenceKey: key,
                deviceId: vscode.env.machineId,
                deviceInfo: `VS Code ${vscode.version} / ${getOsPlatformLabel()}`,
            }),
            signal: AbortSignal.timeout(3_000),
        });

        // Record successful server contact.
        await context.secrets.store(SECRET_LAST_SERVER_CHECK, Date.now().toString());

        if (response.status === 403 || response.status === 404) {
            return 'revoked';
        }

        return response.ok ? 'confirmed' : 'unknown';
    } catch {
        // Unreachable / timeout -- no answer (optimistic).
        return 'unknown';
    }
}

// ── When the server is asked ───────────────────────────────────────────────

/**
 * How long until the server should next be asked whether the key was revoked: 0 when a check
 * is due, which it is a week after the server last answered, or when it never has.
 *
 * @param lastServerCheck - when the server last answered (epoch ms), if it has
 * @param now - the time now (epoch ms)
 */
export function msUntilServerCheck(lastServerCheck: number | undefined, now: number): number {
    if (lastServerCheck === undefined || !Number.isFinite(lastServerCheck) || lastServerCheck > now) {
        return 0;
    }
    return Math.max(0, lastServerCheck + SERVER_CHECK_INTERVAL_MS - now);
}

/**
 * Ask the server about revocation when a check is due, now and for as long as the extension
 * runs. The time of the last answer is kept in SecretStorage, so the week is counted across
 * restarts: a timer alone would only ever fire in a window left open for a week.
 *
 * A check that got no answer is tried again after `SERVER_CHECK_RETRY_MS`.
 *
 * Start this after `verifyLicenceFromSettings` has settled, which stores the key a check uses.
 *
 * @param onState - given the licence state after each check
 * @param onError - given a failure of a check, which does not stop the checks
 * @returns a disposable that stops the checks
 */
export function startRevocationChecks(
    context: vscode.ExtensionContext,
    onState: (state: LicenceState) => void,
    onError: (err: unknown) => void,
): { dispose(): void } {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const schedule = async (afterAttempt: boolean): Promise<void> => {
        const { lastServerCheck } = await loadPersistedState(context.secrets);
        if (stopped) { return; }
        const wait = msUntilServerCheck(lastServerCheck, Date.now());
        // After an attempt with no answer the check is still due: wait before the next one.
        timer = setTimeout(run, afterAttempt ? Math.max(wait, SERVER_CHECK_RETRY_MS) : wait);
    };

    const run = async (): Promise<void> => {
        try {
            const state = await checkServerForRevocation(context);
            if (!stopped) { onState(state); }
        } catch (err) {
            onError(err);
        }
        if (!stopped) { schedule(true).catch(onError); }
    };

    schedule(false).catch(onError);

    return {
        dispose(): void {
            stopped = true;
            clearTimeout(timer);
        },
    };
}

// ── Helpers ────────────────────────────────────────────────────────────────

function getOsPlatformLabel(): string {
    switch (process.platform) {
        case 'win32': return 'Windows';
        case 'darwin': return 'macOS';
        case 'linux': return 'Linux';
        default: return process.platform;
    }
}
