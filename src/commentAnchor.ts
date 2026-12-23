/** The commented lines with some lines around them, to find them again after edits. */
export interface CommentAnchor {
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
  return text.split(/\r\n|\n|\r/);
}

export function createAnchor(
  content: readonly string[],
  startLine: number,
  endLine: number,
): CommentAnchor {
  return {
    lines: content.slice(startLine, endLine + 1),
    before: content.slice(Math.max(0, startLine - contextLineCount), startLine),
    after: content.slice(endLine + 1, endLine + 1 + contextLineCount),
  };
}

/**
 * Finds the commented lines. Lines that occur more than once, or that say little, such
 * as a closing brace, only count when the lines around them match too.
 */
export function locateAnchor(
  anchor: CommentAnchor,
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
    if (anchor.lines.every((line, index) => content[startLine + index] === line)) {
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
  const isFound = best && best.score >= surroundings.score && (
    best.score > 0
    || (candidates.length === 1 && anchor.lines.some(isDistinctive))
    || hasSameContext(anchor, content, best.startLine)
  );
  return isFound ? toLocation(best.startLine, true) : toLocation(surroundings.startLine, false);
}

function getContextScore(
  anchor: CommentAnchor,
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
  anchor: CommentAnchor,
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
