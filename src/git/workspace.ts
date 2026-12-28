/** What is checked out, and whether any files differ from it. */
export interface WorkspaceState {
  /** Undefined when there are no commits yet. */
  readonly commit?: string;
  /** Undefined when no branch is checked out, such as during a rebase. */
  readonly branch?: string;
  /** Includes files that Git does not track yet, but not those that it ignores. */
  readonly hasUncommittedChanges: boolean;
}

export const workspaceStateArgs = [
  'status',
  '--porcelain=v2',
  '--branch',
  // Counting the commits can be slow, and is not needed.
  '--no-ahead-behind',
  // Only names a new folder, and not all files in it.
  '--untracked-files=normal',
  '-z',
];

/** Reads the output of `git status` with {@link workspaceStateArgs}. */
export function parseWorkspaceState(output: string): WorkspaceState {
  const lines = output.split('\0');
  const readHeader = (name: string): string | undefined =>
    lines.find((line) => line.startsWith(`# ${name} `))?.slice(`# ${name} `.length);
  const commit = readHeader('branch.oid');
  const branch = readHeader('branch.head');
  return {
    commit: commit === '(initial)' ? undefined : commit,
    branch: branch === '(detached)' ? undefined : branch,
    hasUncommittedChanges: lines.some((line) => line !== '' && !line.startsWith('# ')),
  };
}
