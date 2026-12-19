import { TextDecoder } from 'node:util';

export interface LineChangeCounts {
  readonly added: number;
  readonly removed: number;
}

export function getLineChangeCounts(
  previousContent: Buffer | undefined,
  currentContent: Buffer | undefined,
): LineChangeCounts | undefined {
  const previousLines = getLines(previousContent);
  const currentLines = getLines(currentContent);
  if (!previousLines || !currentLines) {
    return undefined;
  }

  const maxDistance = previousLines.length + currentLines.length;
  if (maxDistance === 0) {
    return { added: 0, removed: 0 };
  }

  const offset = maxDistance;
  let frontier = new Int32Array(maxDistance * 2 + 1);
  frontier[offset + 1] = 0;
  const trace: Int32Array[] = [];

  for (let distance = 0; distance <= maxDistance; distance++) {
    trace.push(frontier.slice());
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const index = offset + diagonal;
      let x = diagonal === -distance
        || (diagonal !== distance && frontier[index - 1] < frontier[index + 1])
        ? frontier[index + 1]
        : frontier[index - 1] + 1;
      let y = x - diagonal;

      while (
        x < previousLines.length
        && y < currentLines.length
        && previousLines[x] === currentLines[y]
      ) {
        x++;
        y++;
      }

      frontier[index] = x;
      if (x >= previousLines.length && y >= currentLines.length) {
        return countEdits(trace, distance, offset, previousLines.length, currentLines.length);
      }
    }
  }

  throw new Error('Unable to calculate line changes.');
}

function getLines(content: Buffer | undefined): string[] | undefined {
  const bytes = content ?? Buffer.alloc(0);
  if (bytes.includes(0)) {
    return undefined;
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      return undefined;
    }
    throw error;
  }
  if (text.length === 0) {
    return [];
  }

  const lines = text.split(/\r\n|\n|\r/);
  if (/(\r\n|\n|\r)$/.test(text)) {
    lines.pop();
  }
  return lines;
}

function countEdits(
  trace: readonly Int32Array[],
  distance: number,
  offset: number,
  previousLength: number,
  currentLength: number,
): LineChangeCounts {
  let x = previousLength;
  let y = currentLength;
  let added = 0;
  let removed = 0;

  for (let step = distance; step >= 0; step--) {
    const frontier = trace[step];
    const diagonal = x - y;
    const previousDiagonal = diagonal === -step
      || (diagonal !== step && frontier[offset + diagonal - 1] < frontier[offset + diagonal + 1])
      ? diagonal + 1
      : diagonal - 1;
    const previousX = frontier[offset + previousDiagonal];
    const previousY = previousX - previousDiagonal;

    while (x > previousX && y > previousY) {
      x--;
      y--;
    }

    if (step > 0) {
      if (x === previousX) {
        added++;
      } else {
        removed++;
      }
    }
    x = previousX;
    y = previousY;
  }

  return { added, removed };
}
