export interface LineChangeCounts {
  readonly added: number;
  readonly removed: number;
}

/**
 * Reads the output of `git diff --numstat -z`. The result has the new path of each file,
 * and no counts for binary files.
 */
export function parseLineCounts(output: string): Map<string, LineChangeCounts | undefined> {
  const counts = new Map<string, LineChangeCounts | undefined>();
  const tokens = output.split('\0');
  for (let index = 0; index < tokens.length - 1; index++) {
    const [added, removed, ...pathParts] = tokens[index].split('\t');
    let filePath = pathParts.join('\t');
    if (!filePath) {
      // The old and new path of a renamed file follow separately.
      filePath = tokens[index + 2];
      index += 2;
    }
    counts.set(
      filePath,
      added === '-' ? undefined : { added: Number(added), removed: Number(removed) },
    );
  }
  return counts;
}
