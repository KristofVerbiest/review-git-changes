/** What is checked out, and how many files differ from it. */
export interface WorkspaceState {
  /** Undefined when there are no commits yet. */
  readonly commit?: string;
  /** Undefined when no branch is checked out, such as during a rebase. */
  readonly branch?: string;
  /** Includes files that Git does not track yet, but not those that it ignores. */
  readonly uncommittedFiles: number;
}

export const workspaceStateArgs = [
  'status',
  '--porcelain=v2',
  '--branch',
  // Counting the commits can be slow, and is not needed.
  '--no-ahead-behind',
  '--untracked-files=all',
  '-z',
];

/** Reads the output of `git status` with {@link workspaceStateArgs}. */
export function parseWorkspaceState(output: string): WorkspaceState {
  const lines = output.split('\0');
  let commit: string | undefined;
  let branch: string | undefined;
  let uncommittedFiles = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith('# branch.oid ')) {
      const value = line.slice('# branch.oid '.length);
      commit = value === '(initial)' ? undefined : value;
    } else if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length);
      branch = value === '(detached)' ? undefined : value;
    } else if (/^[12u?] /.test(line)) {
      uncommittedFiles++;
      if (line.startsWith('2 ')) {
        // The old path of a renamed file follows as a separate item.
        index++;
      }
    }
  }
  return { commit, branch, uncommittedFiles };
}
