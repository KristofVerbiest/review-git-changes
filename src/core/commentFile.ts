import type { ThreadAnchor } from './threadAnchor';

/** Who wrote a comment. It is the heading above the comment in the file. */
export type CommentAuthor = 'You' | 'Agent';

export interface WrittenComment {
  readonly author: CommentAuthor;
  readonly body: string;
}

/** What the file of a comment thread says. */
export interface CommentFile {
  /** Says what the comment is about. Free text that an agent can write. */
  readonly title?: string;
  readonly path: string;
  readonly side: 'before' | 'after';
  /** The first commented line, counted from 0. The anchor says how many lines there are. */
  readonly startLine: number;
  readonly anchor: ThreadAnchor;
  /** True when the user marked it as resolved. Left out otherwise. */
  readonly resolved?: true;
  readonly comments: readonly WrittenComment[];
}

/** A comment with its replies. */
export interface CommentThread extends CommentFile {
  readonly id: string;
}

const replyHint = '<!-- Write your reply here. Leave the rest of this file as it is, and do not delete it. -->';
const beforeSide = 'before the change';
const resolvedStatus = 'resolved';
const codeFence = '```';

/** Returns the text of a comment file. It ends with an empty place for the reply of an agent. */
export function formatCommentFile(file: CommentFile): string {
  const { anchor, startLine } = file;
  const endLine = startLine + anchor.lines.length;
  const lineRange = anchor.lines.length > 1 ? `${startLine + 1}-${endLine}` : `${endLine}`;
  return [
    ...file.title ? [`# ${file.title}`, ''] : [],
    `File: ${file.path}:${lineRange}`,
    ...file.side === 'before' ? [`Side: ${beforeSide}`] : [],
    ...file.resolved ? [`Status: ${resolvedStatus}`] : [],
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
 * Reads the text of a comment file, after people or agents may have changed it. An agent can also
 * have written the whole file, with only the commented lines in the code block. Returns undefined
 * when something in it is not understood, so that it is never ignored or overwritten.
 */
export function parseCommentFile(text: string): CommentFile | undefined {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const codeStart = lines.findIndex((line) => getFenceAfter(line, undefined));
  const fence = getFenceAfter(lines[codeStart] ?? '', undefined);
  const codeEnd = lines.findIndex((line, index) => index > codeStart && !getFenceAfter(line, fence));
  if (codeStart < 0 || codeEnd < 0) {
    return undefined;
  }
  const header = parseHeader(lines.slice(0, codeStart));
  const [, path, firstNumber] = header?.file?.match(/^(.+):(\d+)(?:-\d+)?$/) ?? [];
  const code = parseCode(lines.slice(codeStart + 1, codeEnd), Number(firstNumber));
  const comments = parseComments(lines.slice(codeEnd + 1));
  if (!header || !path || !isInRepository(path) || !code || !comments) {
    return undefined;
  }
  const { title, side, status } = header;
  return {
    ...title ? { title } : {},
    path,
    side: side ? 'before' : 'after',
    ...code,
    ...status ? { resolved: true } : {},
    comments,
  };
}

/** Returns what to call a comment in a list: its title, or else the start of the first comment. */
export function getTitle({ title, comments }: CommentFile): string {
  return title ?? comments[0].body.split(/\r\n|\n|\r/).find((line) => line.trim())?.trim() ?? '';
}

/** Returns the last commented line, counted from 0. */
export function getEndLine({ startLine, anchor }: CommentFile): number {
  return startLine + anchor.lines.length - 1;
}

/** Returns the index of the last comment of the user, or -1. Only that one can be edited. */
export function getLastUserCommentIndex(comments: readonly WrittenComment[]): number {
  return comments.map(({ author }) => author).lastIndexOf('You');
}

interface Header {
  readonly title?: string;
  readonly file?: string;
  readonly side?: string;
  readonly status?: string;
}

/**
 * Reads the lines above the code. Any title is fine, or none. Returns undefined when another line
 * is not understood, or is there twice.
 */
function parseHeader(lines: readonly string[]): Header | undefined {
  const header: { -readonly [Name in keyof Header]: Header[Name] } = {};
  for (const line of lines.filter((text) => text.trim())) {
    const [, title] = line.match(/^#+(?:\s+(.*))?$/) ?? [];
    const [, label, value] = line.match(/^(File|Side|Status):\s*(.*?)\s*$/) ?? [];
    const name = label?.toLowerCase() as 'file' | 'side' | 'status' | undefined;
    if (name && header[name] === undefined) {
      header[name] = value;
    } else if (!name && line.startsWith('#') && header.title === undefined) {
      header.title = title?.trim() ?? '';
    } else {
      return undefined;
    }
  }
  const { side = beforeSide, status = resolvedStatus } = header;
  return side === beforeSide && status === resolvedStatus ? header : undefined;
}

/** Git refuses other paths, and then the whole review could not be loaded. */
function isInRepository(filePath: string): boolean {
  return !/^[a-z]:/i.test(filePath)
    && filePath.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..');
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

/** @param firstNumber The line number above the code. Only used for code without line numbers. */
function parseCode(
  code: readonly string[],
  firstNumber: number,
): Pick<CommentFile, 'startLine' | 'anchor'> | undefined {
  // The space after the bar can be gone, because some editors remove spaces at the end of a line.
  const parsed = code.map((line) => line.match(/^([> ]) +(\d+) \|(?: (.*))?$/s));
  if (parsed.every((match) => !match)) {
    return code.length > 0 && firstNumber > 0
      ? { startLine: firstNumber - 1, anchor: { lines: code, before: [], after: [] } }
      : undefined;
  }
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
