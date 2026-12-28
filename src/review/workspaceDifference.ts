import type { GitComparison } from '../git/comparison';
import type { WorkspaceState } from '../git/workspace';

/** How the files in the workspace differ from the reviewed code. */
export type WorkspaceDifference =
  /** Another commit is checked out. */
  | { readonly kind: 'commit' }
  /** The reviewed commit is checked out, but there are changes that are not in the review. */
  | { readonly kind: 'uncommitted' }
  /** The state of the workspace could not be read. */
  | { readonly kind: 'unknown' };

/** A message about the workspace, to show above the changed files. */
export interface WorkspaceNotice {
  readonly text: string;
  /** Whether to offer the local changes, because these are what is missing. */
  readonly offerLocalChanges: boolean;
}

/** Returns undefined when the workspace has the reviewed code, and for local changes. */
export function findWorkspaceDifference(
  { mode, targetBranch, targetRevision }: GitComparison,
  workspace: WorkspaceState | undefined,
): WorkspaceDifference | undefined {
  if (mode === 'local') {
    return undefined;
  }
  if (!workspace) {
    return { kind: 'unknown' };
  }
  const { commit, branch, hasUncommittedChanges } = workspace;
  // There can be a new commit on the reviewed branch while it is read. A refresh then follows.
  const isReviewedBranch = branch !== undefined && branch === targetBranch;
  if (commit !== targetRevision && !isReviewedBranch) {
    return { kind: 'commit' };
  }
  return hasUncommittedChanges ? { kind: 'uncommitted' } : undefined;
}

/** Returns undefined when there is nothing to say about the workspace. */
export function getWorkspaceNotice(
  difference: WorkspaceDifference | undefined,
): WorkspaceNotice | undefined {
  switch (difference?.kind) {
    case 'commit':
      return { text: 'Your workspace is not on this branch.', offerLocalChanges: false };
    case 'uncommitted':
      return { text: 'Uncommitted changes are not included.', offerLocalChanges: true };
    default:
      return undefined;
  }
}
