import type { ThreadAnchor } from './threadAnchor';

/** Who wrote a comment. It is the heading above the comment in the file. */
export type CommentAuthor = 'You' | 'Agent';

export interface WrittenComment {
  readonly author: CommentAuthor;
  readonly body: string;
}

/** What the file of a comment thread says. */
export interface CommentFile {
  readonly path: string;
  /**
   * The branch with the commented code: a local one, or the full name of a remote one, such as
   * `refs/remotes/origin/feature`. For local changes it is the active branch, if there is one.
   */
  readonly branch?: string;
  readonly side: 'before' | 'after';
  /** The first commented line, counted from 0. The anchor says how many lines there are. */
  readonly startLine: number;
  readonly anchor: ThreadAnchor;
  readonly comments: readonly WrittenComment[];
}

/** A comment with its replies. */
export interface CommentThread extends CommentFile {
  readonly id: string;
}

const replyHint = '<!-- Write your reply here. Leave the rest of this file as it is, and do not delete it. -->';
const beforeSide = 'Side: before the change';
const noBranch = 'Review: local changes';
const localBranchPrefix = 'Review: branch ';
const remoteBranchPrefix = 'Review: remote branch ';
const remoteRefPrefix = 'refs/remotes/';
const codeFence = '```';

/** Returns the text of a comment file. It ends with an empty place for the reply of an agent. */
export function formatCommentFile(file: CommentFile): string {
  const { anchor, startLine } = file;
  const endLine = startLine + anchor.lines.length;
  const lineRange = anchor.lines.length > 1 ? `${startLine + 1}-${endLine}` : `${endLine}`;
  return [
    `# ${file.path}:${lineRange}`,
    '',
    formatBranch(file.branch),
    ...file.side === 'before' ? [beforeSide] : [],
    '',
    codeFence,
    ...formatCode(anchor, startLine),
    codeFence,
    '',
    ...file.comments.flatMap(({ author, body }) => [`## ${author}`, '', ...formatBody(body), '']),
    '## Agent',
    '',
    replyHint,
    '',
  ].join('\n');
}

/**
 * Reads the text of a comment file, after people or agents may have changed it. Returns undefined
 * when something in it is not understood, so that it is never ignored or overwritten.
 */
export function parseCommentFile(text: string): CommentFile | undefined {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const codeStart = lines.indexOf(codeFence);
  const codeEnd = lines.indexOf(codeFence, codeStart + 1);
  if (codeStart < 0 || codeEnd < 0) {
    return undefined;
  }
  const [title, review, side, ...unknown] = lines.slice(0, codeStart).filter((line) => line.trim());
  const path = title?.match(/^# (.+):\d+(?:-\d+)?$/)?.[1];
  const branch = parseBranch(review);
  const code = parseCode(lines.slice(codeStart + 1, codeEnd));
  const comments = parseComments(lines.slice(codeEnd + 1));
  if (!path || !isInRepository(path) || !branch || !code || !comments || unknown.length > 0
    || (side !== undefined && side !== beforeSide)) {
    return undefined;
  }
  return { path, ...branch, side: side ? 'before' : 'after', ...code, comments };
}

/** Returns the last commented line, counted from 0. */
export function getEndLine({ startLine, anchor }: CommentFile): number {
  return startLine + anchor.lines.length - 1;
}

/** Returns the index of the last comment of the user, or -1. Only that one can be edited. */
export function getLastUserCommentIndex(comments: readonly WrittenComment[]): number {
  return comments.map(({ author }) => author).lastIndexOf('You');
}

/** Git refuses other paths, and then the whole review could not be loaded. */
function isInRepository(filePath: string): boolean {
  return !/^[a-z]:/i.test(filePath)
    && filePath.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..');
}

function formatBranch(branch: string | undefined): string {
  if (branch === undefined) {
    return noBranch;
  }
  return branch.startsWith(remoteRefPrefix)
    ? `${remoteBranchPrefix}${branch.slice(remoteRefPrefix.length)}`
    : `${localBranchPrefix}${branch}`;
}

function parseBranch(line: string | undefined): Pick<CommentFile, 'branch'> | undefined {
  if (line === noBranch) {
    return {};
  }
  if (line?.startsWith(remoteBranchPrefix)) {
    return { branch: `${remoteRefPrefix}${line.slice(remoteBranchPrefix.length)}` };
  }
  return line?.startsWith(localBranchPrefix)
    ? { branch: line.slice(localBranchPrefix.length) }
    : undefined;
}

/** Shows the code with line numbers, and a mark before the commented lines. */
function formatCode({ before, lines, after }: ThreadAnchor, startLine: number): string[] {
  const code = [...before, ...lines, ...after];
  const firstNumber = startLine - before.length + 1;
  const width = String(firstNumber + code.length - 1).length;
  return code.map((line, index) => {
    const isCommented = index >= before.length && index < before.length + lines.length;
    const number = String(firstNumber + index).padStart(width);
    return `${isCommented ? '>' : ' '} ${number} | ${line}`;
  });
}

function parseCode(
  code: readonly string[],
): Pick<CommentFile, 'startLine' | 'anchor'> | undefined {
  // The space after the bar can be gone, because some editors remove spaces at the end of a line.
  const parsed = code.map((line) => line.match(/^([> ]) +(\d+) \|(?: (.*))?$/s));
  const marks = parsed.map((match) => match?.[1] ?? '?').join('');
  const [, before, commented] = marks.match(/^( *)(>+) *$/) ?? [];
  if (!commented) {
    return undefined;
  }
  const lines = parsed.map((match) => match?.[3] ?? '');
  const start = before.length;
  const end = start + commented.length;
  return {
    startLine: Number(parsed[start]?.[2]) - 1,
    anchor: { lines: lines.slice(start, end), before: lines.slice(0, start), after: lines.slice(end) },
  };
}

/** Keeps a comment apart from the next one, whatever Markdown is in it. */
function formatBody(body: string): string[] {
  const lines = body.split(/\r\n|\n|\r/);
  const openFence = lines.reduce<string | undefined>(
    (fence, line) => getFenceAfter(line, fence),
    undefined,
  );
  return [
    // Markdown shows an escaped heading as text.
    ...lines.map((line) => /^\\*## (You|Agent)\s*$/.test(line) ? `\\${line}` : line),
    ...openFence ? [openFence] : [],
  ];
}

function parseComments(lines: readonly string[]): WrittenComment[] | undefined {
  const comments: { author: CommentAuthor; lines: string[] }[] = [];
  let fence: string | undefined;
  for (const [index, line] of lines.entries()) {
    const heading = fence ? undefined : line.match(/^## (You|Agent)\s*$/)?.[1];
    const next = getFenceAfter(line, fence);
    // A code block that is never closed would hide the comments below it, so it does not count.
    const isClosed = lines.slice(index + 1).some((later) => !getFenceAfter(later, next));
    fence = isClosed ? next : undefined;
    if (heading) {
      comments.push({ author: heading as CommentAuthor, lines: [] });
    } else if (comments.length > 0) {
      comments[comments.length - 1].lines.push(line);
    } else if (line.trim()) {
      return undefined;
    }
  }
  const written = comments
    .map(({ author, lines: body }) => ({
      author,
      body: body
        .map((line) => line.replace(/^\\(?=\\*## (You|Agent)\s*$)/, ''))
        .join('\n')
        .replace(author === 'Agent' ? replyHint : '', '')
        .trim(),
    }))
    .filter(({ body }) => body);
  return written.length > 0 ? written : undefined;
}

/** Returns the fence of the code block that a line is in, given the fence of the line above it. */
function getFenceAfter(line: string, fence: string | undefined): string | undefined {
  const [, mark, info] = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/) ?? [];
  if (!mark) {
    return fence;
  }
  if (fence) {
    return mark.startsWith(fence) && !info.trim() ? undefined : fence;
  }
  return mark.startsWith('`') && info.includes('`') ? undefined : mark;
}
