import * as vscode from "vscode";

export type LinkTarget =
  | { kind: "command"; command: string; args: unknown[] }
  | { kind: "uri"; uri: vscode.Uri };

/**
 * A link to a file, as markdown writes it, in its parts: the path with its percent-escapes
 * read (`Garden%20plan.md` is the file `Garden plan.md`), and what follows a `#`, if anything.
 * An escape that cannot be read is left as it is.
 */
function splitFileLink(link: string): { path: string; fragment: string } {
  const hash = link.indexOf("#");
  const rawPath = hash === -1 ? link : link.slice(0, hash);
  const rawFragment = hash === -1 ? "" : link.slice(hash + 1);
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  return { path: decode(rawPath), fragment: decode(rawFragment) };
}

/** A fragment VS Code reads as a place in the file: `L10`, `L10,5`, `10`. */
const LINE_FRAGMENT = /^L?\d+(,\d+)?(-L?\d+(,\d+)?)?$/;

export function resolveImageTarget(
  url: string,
  documentUri: vscode.Uri,
): vscode.Uri | undefined {
  const trimmed = url.trim();
  if (!trimmed) {
    return;
  }

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("file:")
  ) {
    try {
      return vscode.Uri.parse(trimmed);
    } catch {
      return;
    }
  }

  // A file: the path is what is before a `#`, with its escapes read.
  const { path } = splitFileLink(trimmed);
  if (!path) {
    return;
  }
  if (path.startsWith("/")) {
    return vscode.Uri.file(path);
  }

  return vscode.Uri.joinPath(documentUri, "..", path);
}

export function resolveLinkTarget(
  url: string,
  documentUri: vscode.Uri,
): LinkTarget | undefined {
  const trimmed = url.trim();
  if (!trimmed) {
    return;
  }

  if (trimmed.startsWith("#")) {
    const anchor = trimmed.substring(1);
    return {
      kind: "command",
      command: "as-notes.navigateToAnchor",
      args: [anchor, documentUri.toString()],
    };
  }

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:")
  ) {
    return { kind: "uri", uri: vscode.Uri.parse(trimmed) };
  }

  if (trimmed.startsWith("file:")) {
    try {
      return { kind: "uri", uri: vscode.Uri.parse(trimmed) };
    } catch {
      return;
    }
  }

  // A file: `Garden%20plan.md` is the file `Garden plan.md`, and `Plan.md#soil` is the file
  // `Plan.md` at its heading "soil", not a file named `Plan.md#soil`.
  const { path, fragment } = splitFileLink(trimmed);
  const file = path.startsWith("/")
    ? vscode.Uri.file(path)
    : vscode.Uri.joinPath(documentUri, "..", path);

  if (!fragment) {
    return { kind: "uri", uri: file };
  }
  if (LINE_FRAGMENT.test(fragment)) {
    // VS Code opens the file at that line.
    return { kind: "uri", uri: file.with({ fragment }) };
  }
  // A heading of the other file: the same command that goes to a heading of this one.
  return {
    kind: "command",
    command: "as-notes.navigateToAnchor",
    args: [fragment, file.toString()],
  };
}

export function toCommandUri(command: string, args: unknown[]): vscode.Uri {
  return vscode.Uri.parse(
    `command:${command}?${encodeURIComponent(JSON.stringify(args))}`,
  );
}

const DEFAULT_WEB_BASE = "https://github.com";

function normalizeBase(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Resolves a mention slug (@username or @org/team) to a forge profile or team URL.
 *
 * @param slug - The segment after @ (e.g. "alice", "org/team")
 * @param webBaseUrl - Optional forge web base URL (e.g. https://gitlab.com)
 * @returns URI for the profile or team page, or undefined if invalid
 */
export function resolveMentionTarget(
  slug: string,
  webBaseUrl: string = DEFAULT_WEB_BASE,
): vscode.Uri | undefined {
  const trimmed = slug.trim();
  if (!trimmed) {
    return undefined;
  }
  return vscode.Uri.parse(`${normalizeBase(webBaseUrl)}/${trimmed}`);
}

/**
 * Resolves an issue reference to a forge issue URL.
 *
 * @param owner - Repository owner (from git remote or @user/repo)
 * @param repo - Repository name
 * @param number - Issue or PR number
 * @param webBaseUrl - Optional forge web base URL (e.g. https://gitlab.com)
 * @param issuePathSegment - Optional forge issue path segment (e.g. issues, -/issues)
 * @returns URI for the issue, or undefined if any part is missing
 */
export function resolveIssueRefTarget(
  owner: string,
  repo: string,
  number: number,
  webBaseUrl: string = DEFAULT_WEB_BASE,
  issuePathSegment: string = "issues",
): vscode.Uri | undefined {
  const o = owner?.trim();
  const r = repo?.trim();
  if (!o || !r || number === null || number === undefined || number < 1) {
    return undefined;
  }
  const issuePath = issuePathSegment.replace(/^\/+|\/+$/g, "");
  return vscode.Uri.parse(`${normalizeBase(webBaseUrl)}/${o}/${r}/${issuePath}/${number}`);
}
