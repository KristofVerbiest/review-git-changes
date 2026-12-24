import path from 'node:path';

export function findRepositoryRoot(
  workspacePath: string,
  repositoryRoots: readonly string[],
): string | undefined {
  const resolvedWorkspacePath = path.resolve(workspacePath);
  const matchingRoots = repositoryRoots
    .map((root) => path.resolve(root))
    .filter((root) => containsPath(root, resolvedWorkspacePath))
    .sort((left, right) => right.length - left.length);

  if (matchingRoots.length > 0) {
    return matchingRoots[0];
  }

  const nestedRoots = repositoryRoots
    .map((root) => path.resolve(root))
    .filter((root) => containsPath(resolvedWorkspacePath, root));

  return nestedRoots.length === 1 ? nestedRoots[0] : undefined;
}

function containsPath(root: string, candidate: string): boolean {
  const relativePath = path.relative(root, candidate);
  return relativePath === ''
    || (relativePath !== '..'
      && !relativePath.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relativePath));
}
