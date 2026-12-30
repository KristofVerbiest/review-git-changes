/** The commented lines with some lines around them, to find them again after edits. */
export interface ThreadAnchor {
  readonly lines: readonly string[];
  readonly before: readonly string[];
  readonly after: readonly string[];
}

export interface AnchorLocation {
  readonly startLine: number;
  readonly endLine: number;
  /** False when the lines are gone. The location is then only an estimate. */
  readonly found: boolean;
}

const contextLineCount = 3;

export function splitLines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
}

export function createAnchor(
  content: readonly string[],
  startLine: number,
  endLine: number,
): ThreadAnchor {
  return {
    lines: content.slice(startLine, endLine + 1),
    before: content.slice(Math.max(0, startLine - contextLineCount), startLine),
    after: content.slice(endLine + 1, endLine + 1 + contextLineCount),
  };
}

/** Returns whether the commented lines are at the given line. */
export function isAnchorAt(
  anchor: ThreadAnchor,
  content: readonly string[],
  startLine: number,
): boolean {
  return startLine + anchor.lines.length <= content.length
    && anchor.lines.every((line, index) => content[startLine + index] === line);
}

/** A replaced piece of text, with its place in the text before the edit. */
export interface TextEdit {
  readonly range: {
    readonly start: { readonly line: number; readonly character: number };
    readonly end: { readonly line: number; readonly character: number };
  };
  readonly text: string;
}

/** Returns where a line is after edits that were made at the same time. */
export function moveLine(line: number, edits: readonly TextEdit[]): number {
  let moved = line;
  for (const { range: { start, end }, text } of edits) {
    const addedLines = splitLines(text).length - 1;
    if (end.line < line || (end.line === line && (end.character === 0 || start.line < line))) {
      moved += addedLines - (end.line - start.line);
    } else if (start.line < line) {
      // The line itself was replaced.
      moved += Math.min(0, start.line + addedLines - line);
    }
  }
  return Math.max(0, moved);
}

/**
 * Finds the commented lines. Lines that occur more than once, or that say little, such
 * as a closing brace, only count when the lines around them match too. An agent only writes the
 * commented lines, and then the closest ones count.
 */
export function locateAnchor(
  anchor: ThreadAnchor,
  content: readonly string[],
  originalStartLine: number,
): AnchorLocation {
  const length = Math.max(1, anchor.lines.length);
  const toLocation = (startLine: number, found: boolean): AnchorLocation => ({
    startLine,
    endLine: Math.min(startLine + length - 1, Math.max(0, content.length - 1)),
    found,
  });

  const candidates: { startLine: number; score: number }[] = [];
  for (let startLine = 0; startLine + length <= content.length; startLine++) {
    if (isAnchorAt(anchor, content, startLine)) {
      candidates.push({ startLine, score: getContextScore(anchor, content, startLine) });
    }
  }
  const byBestMatch = (
    left: { startLine: number; score: number },
    right: { startLine: number; score: number },
  ): number => right.score - left.score
    || Math.abs(left.startLine - originalStartLine) - Math.abs(right.startLine - originalStartLine);
  const [best] = candidates.sort(byBestMatch);

  // Where the surrounding lines are now, whether or not the commented lines are there.
  let surroundings = {
    startLine: Math.min(originalStartLine, Math.max(0, content.length - 1)),
    score: 0,
  };
  for (let startLine = 0; startLine < content.length; startLine++) {
    const candidate = { startLine, score: getContextScore(anchor, content, startLine) };
    if (candidate.score > 0 && byBestMatch(candidate, surroundings) < 0) {
      surroundings = candidate;
    }
  }

  // If other lines took their place there, the same lines elsewhere are a coincidence.
  const hasSurroundings = anchor.before.length + anchor.after.length > 0;
  const isFound = best && best.score >= surroundings.score && (
    !hasSurroundings
    || best.score > 0
    || (candidates.length === 1 && anchor.lines.some(isDistinctive))
    || hasSameContext(anchor, content, best.startLine)
  );
  return isFound ? toLocation(best.startLine, true) : toLocation(surroundings.startLine, false);
}

function getContextScore(
  anchor: ThreadAnchor,
  content: readonly string[],
  startLine: number,
): number {
  const beforeStart = startLine - anchor.before.length;
  const afterStart = startLine + anchor.lines.length;
  return anchor.before.filter(
    (line, index) => isDistinctive(line) && content[beforeStart + index] === line,
  ).length + anchor.after.filter(
    (line, index) => isDistinctive(line) && content[afterStart + index] === line,
  ).length;
}

function hasSameContext(
  anchor: ThreadAnchor,
  content: readonly string[],
  startLine: number,
): boolean {
  const current = createAnchor(content, startLine, startLine + anchor.lines.length - 1);
  return JSON.stringify([current.before, current.after])
    === JSON.stringify([anchor.before, anchor.after]);
}

function isDistinctive(line: string): boolean {
  return (line.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3;
}
