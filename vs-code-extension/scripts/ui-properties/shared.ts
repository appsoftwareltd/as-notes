/** Rules every webview target shares. A specification runs in Bombadil's runtime and imports nothing from the extension. */
import { always } from '@antithesishq/bombadil';
import { actions, extract } from '@antithesishq/bombadil/browser';

export { noUncaughtExceptions, noUnhandledPromiseRejections } from '@antithesishq/bombadil/browser/defaults/properties';

const leftovers = extract((state) => /\bundefined\b|\[object Object\]|\bNaN\b|Invalid Date/.test(state.document.body?.innerText ?? ''));
export const noProgramLeftoversShown = always(() => !leftovers.current);

/** Names and text from notes are shown, never run: the sample data holds markup that would set this. */
const injected = extract((state) => Boolean((state.window as unknown as { __injected?: number }).__injected));
export const nothingInjected = always(() => !injected.current);

const violation = extract((state) => Boolean((state.window as unknown as { __cspViolation?: string }).__cspViolation));
export const noCspViolation = always(() => !violation.current);

export const keys = actions(() => [{ PressKey: { code: 27 } }, { PressKey: { code: 13 } }, { PressKey: { code: 9 } }, { PressKey: { code: 40 } }, { PressKey: { code: 38 } }]);
