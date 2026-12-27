import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ComparisonMode, GitComparison } from '../git/comparison';

/** What the user chose to review. This is enough to open the same review again. */
export interface ReviewTarget {
  readonly mode: ComparisonMode;
  /** A local branch, or the full name of a remote one, such as `refs/remotes/origin/feature`. */
  readonly targetBranch?: string;
  readonly selectedCommit?: string;
}

type ComparisonIdentity = Pick<
  GitComparison,
  'mode' | 'baseRevision' | 'targetRevision' | 'targetBranch' | 'commit'
>;

/**
 * Identifies a review across new commits: the local changes of a repository, a branch,
 * or one commit. What a branch is compared with does not matter.
 */
export function getReviewKey(repositoryPath: string, comparison: ComparisonIdentity): string {
  switch (comparison.mode) {
    case 'local':
      return hashIdentity(repositoryPath, ['local']);
    case 'branch':
      return hashIdentity(repositoryPath, ['branch', comparison.targetBranch ?? null]);
    case 'commit':
      return hashIdentity(repositoryPath, ['commit', comparison.commit ?? null]);
  }
}

function hashIdentity(repositoryPath: string, identity: unknown): string {
  const resolvedPath = path.resolve(repositoryPath);
  const repositoryIdentity = process.platform === 'win32'
    ? resolvedPath.toLowerCase()
    : resolvedPath;
  return createHash('sha256')
    .update(JSON.stringify([repositoryIdentity, identity]))
    .digest('hex');
}
