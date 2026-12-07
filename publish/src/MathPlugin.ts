/**
 * markdown-it plugin that renders LaTeX math expressions using KaTeX.
 *
 * Supports:
 * - Inline math: `$...$`
 * - Display math: `$$...$$`
 * - Fenced code blocks with language `math` or `latex`
 *
 * Renders at build time using KaTeX's `renderToString()`, producing
 * self-contained HTML that requires only the KaTeX CSS stylesheet.
 * Invalid expressions render as the raw source in an error wrapper.
 */

import katex from 'katex';

/**
 * Render a LaTeX expression to HTML using KaTeX.
 * Returns the KaTeX HTML string, or an error-wrapped raw source on failure.
 */
function renderMath(source: string, displayMode: boolean): string {
    try {
        return katex.renderToString(source, {
            displayMode,
            throwOnError: false,
            output: 'htmlAndMathml',
        });
    } catch {
        const escaped = source
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        const tag = displayMode ? 'div' : 'span';
        return `<${tag} class="math-error" title="Invalid LaTeX">${escaped}</${tag}>`;
    }
}

/**
 * Check whether a character at position `pos` is escaped by a preceding backslash.
 */
function isEscaped(src: string, pos: number): boolean {
    let backslashes = 0;
    for (let i = pos - 1; i >= 0; i--) {
        if (src[i] === '\\') backslashes++;
        else break;
    }
    return backslashes % 2 === 1;
}

export function mathPlugin(md: any): void {
    // --- 1. Fenced code blocks: ```math / ```latex ---

    const defaultFence = md.renderer.rules.fence;

    md.renderer.rules.fence = function (tokens: any[], idx: number, options: any, env: any, self: any): string {
        const token = tokens[idx];
        const info = (token.info || '').trim().toLowerCase();

        if (info === 'math' || info === 'latex') {
            const source = token.content.trim();
            if (!source) {
                return '';
            }
            return renderMath(source, true);
        }

        // Fall through to default (or the mermaid plugin's override)
        if (defaultFence) {
            return defaultFence(tokens, idx, options, env, self);
        }
        return self.renderToken(tokens, idx, options);
    };

    // --- 2. Block-level display math: $$ on its own line ---

    md.block.ruler.before('fence', 'math_block', (state: any, startLine: number, endLine: number, silent: boolean) => {
        const startPos = state.bMarks[startLine] + state.tShift[startLine];
        const startMax = state.eMarks[startLine];
        const lineText = state.src.slice(startPos, startMax).trim();

        // Opening line must be exactly $$ (optionally followed by whitespace)
        if (lineText !== '$$') return false;

        // Scan forward for closing $$
        let nextLine = startLine + 1;
        let found = false;
        while (nextLine < endLine) {
            const pos = state.bMarks[nextLine] + state.tShift[nextLine];
            const max = state.eMarks[nextLine];
            const line = state.src.slice(pos, max).trim();
            if (line === '$$') {
                found = true;
                break;
            }
            nextLine++;
        }

        if (!found) return false;
        if (silent) return true;

        // Collect content lines between opening and closing $$
        const contentLines: string[] = [];
        for (let i = startLine + 1; i < nextLine; i++) {
            const pos = state.bMarks[i] + state.tShift[i];
            const max = state.eMarks[i];
            contentLines.push(state.src.slice(pos, max));
        }
        const content = contentLines.join('\n').trim();

        if (!content) {
            // Empty math block - skip
            state.line = nextLine + 1;
            return true;
        }

        const token = state.push('math_block', 'div', 0);
        token.content = content;
        token.map = [startLine, nextLine + 1];
        state.line = nextLine + 1;
        return true;
    }, { alt: ['paragraph'] });

    md.renderer.rules.math_block = (tokens: any[], idx: number) => {
        return renderMath(tokens[idx].content, true);
    };

    // --- 3. Inline and display math via $ and $$ delimiters ---
    //
    // An inline rule, ahead of markdown-it's escape rule, reads math from the source as it is
    // written. The LaTeX reaches KaTeX with its backslashes (`\{`, `\%`) and its `*` and `_`,
    // `\$` is a dollar sign because the escape rule takes it first, and a `$` inside raw HTML
    // or a code span is never looked at.

    md.inline.ruler.before('escape', 'math_inline', (state: any, silent: boolean) => {
        const span = mathSpanAt(state.src, state.pos, state.posMax);
        if (!span) return false;

        if (!silent) {
            const token = state.push('math_inline', '', 0);
            token.content = span.content;
            token.markup = span.display ? '$$' : '$';
        }
        // Move past the match in silent mode too: markdown-it throws on a rule that says yes and stays
        state.pos = span.end;
        return true;
    });

    md.renderer.rules.math_inline = (tokens: any[], idx: number) => {
        return renderMath(tokens[idx].content, tokens[idx].markup === '$$');
    };
}

export interface MathSpan {
    /** The LaTeX between the delimiters, without the spaces at its ends. */
    content: string;
    /** True for `$$...$$`, false for `$...$`. */
    display: boolean;
    /** The position after the closing delimiter. */
    end: number;
}

/**
 * The math that starts at `pos` in markdown source: `$$...$$` (display) or `$...$` (inline),
 * closed on the same line. Null when `pos` is not at a `$`, the delimiter never closes, or there
 * is only white space between the delimiters. A `\$` does not close a span.
 */
export function mathSpanAt(src: string, pos: number, max: number = src.length): MathSpan | null {
    if (src[pos] !== '$' || isEscaped(src, pos)) return null;
    const newline = src.indexOf('\n', pos);
    const lineEnd = newline === -1 || newline > max ? max : newline;

    // Try display math first ($$...$$)
    if (src[pos + 1] === '$') {
        const close = findClosingDouble(src, pos + 2, lineEnd);
        if (close !== -1) {
            const content = src.slice(pos + 2, close).trim();
            if (content.length > 0) {
                return { content, display: true, end: close + 2 };
            }
        }
    }

    // Try inline math ($...$)
    const close = findClosingSingle(src, pos + 1, lineEnd);
    if (close !== -1) {
        const content = src.slice(pos + 1, close).trim();
        if (content.length > 0) {
            return { content, display: false, end: close + 1 };
        }
    }
    return null;
}

/** Find the next unescaped `$$` from `start`, before `end`. */
function findClosingDouble(src: string, start: number, end: number): number {
    for (let i = start; i < end - 1; i++) {
        if (src[i] === '$' && src[i + 1] === '$' && !isEscaped(src, i)) {
            return i;
        }
    }
    return -1;
}

/** Find the next unescaped `$` from `start`, before `end`, that is not part of `$$`. */
function findClosingSingle(src: string, start: number, end: number): number {
    for (let i = start; i < end; i++) {
        if (src[i] === '$' && !isEscaped(src, i)) {
            // If followed by another $, it's a double delimiter - skip
            if (i + 1 < end && src[i + 1] === '$') {
                continue;
            }
            return i;
        }
    }
    return -1;
}
