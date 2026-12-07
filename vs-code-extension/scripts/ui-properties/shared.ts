/** Rules every webview target shares. A specification runs in Bombadil's runtime and imports nothing from the extension. */
import { always } from '@antithesishq/bombadil';
import { actions, extract } from '@antithesishq/bombadil/browser';

export { noUncaughtExceptions, noUnhandledPromiseRejections } from '@antithesishq/bombadil/browser/defaults/properties';

const leftovers = extract((state) => /\bundefined\b|\[object Object\]|\bNaN\b|Invalid Date/.test(state.document.body?.innerText ?? ''));
export const noProgramLeftoversShown = always(() => !leftovers.current);

/**
 * Names and text from notes, cards and safes are shown as text. Every fake host's sample data
 * holds markup (`<img src=x onerror=…>`, `<b>`, `<i>`): were it drawn as HTML, these elements
 * would be in the page. The views' own icons are `<i class="codicon …">` and have a class. (A
 * flag set by the markup's `onerror` would prove nothing: the views' Content-Security-Policy
 * stops inline handlers, so it could never be set.)
 */
const markupDrawn = extract((state) => state.document.querySelectorAll('img[src="x"], b:not([class]), i:not([class]), [onerror]').length);
export const sampleMarkupStaysText = always(() => markupDrawn.current === 0);

const violation = extract((state) => Boolean((state.window as unknown as { __cspViolation?: string }).__cspViolation));
export const noCspViolation = always(() => !violation.current);

export const keys = actions(() => [{ PressKey: { code: 27 } }, { PressKey: { code: 13 } }, { PressKey: { code: 9 } }, { PressKey: { code: 40 } }, { PressKey: { code: 38 } }]);
