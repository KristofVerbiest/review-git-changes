import { createHash } from 'node:crypto';
import path from 'node:path';
import type { GitComparison } from './comparison';

export function getReviewStateStorageKey(
  repositoryPath: string,
  comparison: GitComparison,
): string {
  const resolvedRepositoryPath = path.resolve(repositoryPath);
  const repositoryIdentity = process.platform === 'win32'
    ? resolvedRepositoryPath.toLowerCase()
    : resolvedRepositoryPath;
  const comparisonIdentity = comparison.mode === 'uncommitted'
    ? JSON.stringify([
      comparison.mode,
      comparison.baseRevision ?? null,
    ])
    : JSON.stringify([
      comparison.mode,
      comparison.baseRevision ?? null,
      comparison.targetRevision ?? null,
      comparison.commit ?? null,
    ]);

  return `reviewed-files:${createHash('sha256')
    .update(JSON.stringify([repositoryIdentity, comparisonIdentity]))
    .digest('hex')}`;
}
