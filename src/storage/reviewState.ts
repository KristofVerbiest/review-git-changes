import { createHash } from 'node:crypto';
import path from 'node:path';
import type { GitComparison } from '../git/comparison';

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
    case 'uncommitted':
      return hashIdentity(repositoryPath, ['local']);
    case 'branch':
      return hashIdentity(repositoryPath, ['branch', comparison.targetBranch ?? null]);
    case 'commit':
      return hashIdentity(repositoryPath, ['commit', comparison.commit ?? null]);
  }
}

/** The key of a branch review when it still depended on the local branch to compare with. */
export function getBranchPairKey(
  repositoryPath: string,
  targetBranch: string,
  baseBranch: string,
): string {
  return hashIdentity(repositoryPath, ['branch', targetBranch, baseBranch]);
}

/** The key used up to version 0.2.0, which changed with every commit. */
export function getLegacyStorageKey(
  repositoryPath: string,
  comparison: ComparisonIdentity,
): string {
  const identity = comparison.mode === 'uncommitted'
    ? [comparison.mode, comparison.baseRevision ?? null]
    : [
      comparison.mode,
      comparison.baseRevision ?? null,
      comparison.targetRevision ?? null,
      comparison.commit ?? null,
    ];
  return `reviewed-files:${hashIdentity(repositoryPath, JSON.stringify(identity))}`;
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
