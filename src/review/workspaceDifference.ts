import type { GitComparison } from '../git/comparison';
import type { WorkspaceState } from '../git/workspace';
import type { ReviewTarget } from '../storage/reviewIdentity';

/** How the files in the workspace differ from the reviewed code. */
export type WorkspaceDifference =
  /** Another commit is checked out. Without a branch, none is checked out. */
  | { readonly kind: 'commit'; readonly branch?: string }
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
  const isReviewedBranch = mode === 'branch' && branch !== undefined && branch === targetBranch;
  if (commit !== targetRevision && !isReviewedBranch) {
    return { kind: 'commit', branch };
  }
  return hasUncommittedChanges ? { kind: 'uncommitted' } : undefined;
}

/** Only for a branch, because an older commit clearly is not what is in the workspace. */
export function getWorkspaceNotice(
  { mode }: ReviewTarget,
  difference: WorkspaceDifference | undefined,
): WorkspaceNotice | undefined {
  if (mode !== 'branch' || !difference) {
    return undefined;
  }
  switch (difference.kind) {
    case 'commit':
      return { text: 'Your workspace is not on this branch.', offerLocalChanges: false };
    case 'uncommitted':
      return { text: 'Uncommitted changes are not included.', offerLocalChanges: true };
    case 'unknown':
      return undefined;
  }
}

/** Explains the difference to an agent, which works in the workspace and does not see the view. */
export function describeWorkspaceForAgent(
  { mode }: ReviewTarget,
  difference: WorkspaceDifference | undefined,
): string | undefined {
  switch (difference?.kind) {
    case 'commit': {
      const place = difference.branch === undefined
        ? 'No branch is checked out, and the workspace is not at the reviewed commit.'
        : mode === 'branch'
          ? `The workspace is on ${difference.branch}, not on the reviewed branch.`
          : `The workspace is on ${difference.branch}, at another commit than the reviewed one.`;
      return `${place} Its files can differ from the reviewed code.`;
    }
    case 'uncommitted':
      return 'The workspace has uncommitted changes that are not in the review.';
    default:
      return undefined;
  }
}
