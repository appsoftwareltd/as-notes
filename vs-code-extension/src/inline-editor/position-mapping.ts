/**
 * Utility functions for mapping positions between normalized and original text.
 * 
 * The markdown parser normalizes line endings (CRLF -> LF) before parsing.
 * Remark's positions are based on normalized text. VS Code's positionAt()
 * uses the actual document text. These utilities help map between the two.
 */

/**
 * Where the CRLF line endings of a text are, in positions of its normalized (LF only) form:
 * `crlfs[k]` is the normalized position of the line ending that is the k-th CRLF.
 */
interface CrlfTable {
  text: string;
  crlfs: number[];
  /** Length of the normalized text. */
  normalizedLength: number;
}

/**
 * The table of the text mapped last. The decorator maps every decoration and scope of a
 * document against the same text on each move of the cursor: with the table built once, each
 * position is a binary search, where a walk from the start of the text for each one made a
 * large CRLF note take seconds.
 */
let lastTable: CrlfTable | undefined;

function crlfTableOf(text: string): CrlfTable {
  if (lastTable !== undefined && lastTable.text === text) {
    // Keep the string that was asked with: two strings with the same characters are compared
    // character by character, the same string is not.
    lastTable.text = text;
    return lastTable;
  }
  const crlfs: number[] = [];
  for (let at = text.indexOf('\r\n'); at !== -1; at = text.indexOf('\r\n', at + 2)) {
    // Each CRLF before this one made the normalized text one character shorter.
    crlfs.push(at - crlfs.length);
  }
  lastTable = { text, crlfs, normalizedLength: text.length - crlfs.length };
  return lastTable;
}

/**
 * Maps a position from normalized text (LF only) to original document text.
 * This accounts for CRLF -> LF normalization done by the parser.
 *
 * A position on a line ending maps to its `\r`, so that an exclusive end there leaves the
 * `\r` out and `[start, end)` holds the same text in both forms. A position past the end of
 * the normalized text maps to the end of the original.
 *
 * @param normalizedPos - Position in normalized text
 * @param originalText - Original document text (may contain CRLF)
 * @returns Position in original document text
 *
 * @example
 * ```typescript
 * const normalized = 'Line 1\nLine 2';  // LF only
 * const original = 'Line 1\r\nLine 2';  // CRLF
 * const pos = mapNormalizedToOriginal(6, original); // Returns 6 (at '\r')
 * ```
 */
export function mapNormalizedToOriginal(normalizedPos: number, originalText?: string): number {
  if (!originalText) {
    return normalizedPos;
  }

  const { crlfs, normalizedLength } = crlfTableOf(originalText);

  // If no CRLF, positions match exactly
  if (crlfs.length === 0) {
    return normalizedPos;
  }
  if (normalizedPos >= normalizedLength) {
    return originalText.length;
  }

  // The original is one character further on for each CRLF before the position.
  let low = 0;
  let high = crlfs.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (crlfs[middle] < normalizedPos) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return normalizedPos + low;
}

/**
 * Normalizes heading text to anchor format.
 * 
 * Converts heading text to the format used in markdown anchor links:
 * - Converts to lowercase
 * - Removes non-word characters (except spaces and hyphens)
 * - Replaces spaces with hyphens
 * - Collapses multiple hyphens into single hyphen
 * - Trims leading/trailing whitespace
 * 
 * This matches the GitHub Flavored Markdown (GFM) anchor link generation algorithm.
 * 
 * @param text - The heading text to normalize
 * @returns Normalized anchor text
 * 
 * @example
 * ```typescript
 * normalizeAnchorText('Hello World!') // Returns 'hello-world'
 * normalizeAnchorText('  Test  123  ') // Returns 'test-123'
 * normalizeAnchorText('Multiple---Hyphens') // Returns 'multiple-hyphens'
 * ```
 */
export function normalizeAnchorText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim();
}
