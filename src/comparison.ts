import { execFile } from 'node:child_process';
import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { findBranchBase, listBranches, type BranchBase } from './branchBase';
import { combineRenames, combineStagedRenames } from './renames';

const executeFile = promisify(execFile);

export type ComparisonMode = 'branch' | 'commit' | 'uncommitted';
export type FileChangeStatus =
  | 'added'
  | 'copied'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'type-changed'
  | 'unchanged';
export type ChangeLayer = 'staged' | 'unstaged' | 'untracked';

export interface FileChange {
  readonly path: string;
  readonly previousPath?: string;
  /** The path in the index, when a staged rename is combined with unstaged changes. */
  readonly stagedPath?: string;
  readonly status: FileChangeStatus;
  readonly layer?: ChangeLayer;
  readonly previousContent: Buffer | undefined;
  readonly currentContent: Buffer | undefined;
}

export interface GitComparison {
  readonly mode: ComparisonMode;
  readonly baseRevision?: string;
  readonly targetRevision?: string;
  readonly baseBranch?: string;
  readonly targetBranch?: string;
  readonly commit?: string;
  readonly files: readonly FileChange[];
}

export interface CommitSummary {
  readonly revision: string;
  readonly subject: string;
}

export type ComparisonErrorCode =
  | 'git-command'
  | 'invalid-branch'
  | 'invalid-commit'
  | 'no-merge-base'
  | 'commit-without-parent'
  | 'unmerged-conflicts'
  | 'unsupported-change-status'
  | 'working-tree-changed';

export class ComparisonError extends Error {
  constructor(
    readonly code: ComparisonErrorCode,
    message: string,
    readonly exitCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ComparisonError';
  }
}

interface GitChange {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: FileChangeStatus;
}

export class GitComparisonEngine {
  constructor(private readonly repositoryPath: string) {}

  async listLocalBranches(): Promise<string[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    const output = await this.git(repositoryRoot, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads/',
    ]);
    return output.toString('utf8').split(/\r?\n/).filter((branch) => branch.length > 0);
  }

  async getCurrentBranch(): Promise<string | undefined> {
    const repositoryRoot = await this.getRepositoryRoot();
    try {
      return await this.gitText(repositoryRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    } catch (error) {
      if (error instanceof ComparisonError && error.exitCode === 1) {
        return undefined;
      }
      throw error;
    }
  }

  async listCommitsOnBranch(branch?: string): Promise<CommitSummary[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    const revision = branch
      ? await this.resolveBranch(repositoryRoot, branch)
      : 'HEAD';
    const output = await this.git(repositoryRoot, [
      'log',
      '--no-show-signature',
      '--format=%H%x09%s',
      revision,
    ]);
    return output.toString('utf8').split(/\r?\n/).filter(Boolean).map((line) => {
      const separatorIndex = line.indexOf('\t');
      return {
        revision: line.slice(0, separatorIndex),
        subject: separatorIndex < 0 ? '' : line.slice(separatorIndex + 1),
      };
    });
  }

  /** Determines what a local branch should be compared with. See {@link findBranchBase}. */
  async findBranchBase(branch: string, chosenRef?: string): Promise<BranchBase | undefined> {
    const repositoryRoot = await this.getRepositoryRoot();
    return findBranchBase((args) => this.gitText(repositoryRoot, args), branch, chosenRef);
  }

  /** Lists the local and remote branches that a branch can be compared with. */
  async listBranchBases(): Promise<BranchBase[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    return listBranches((args) => this.gitText(repositoryRoot, args));
  }

  /** Lists the commits where a local branch split off from any of the other local branches. */
  async listMergeBases(branch: string, otherBranches: readonly string[]): Promise<string[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    const mergeBases = new Set<string>();
    for (const other of otherBranches) {
      const mergeBase = await this.findMergeBase(
        repositoryRoot,
        `refs/heads/${other}`,
        `refs/heads/${branch}`,
      );
      if (mergeBase) {
        mergeBases.add(mergeBase);
      }
    }
    return [...mergeBases];
  }

  async compareBranches(targetBranch: string, base: BranchBase): Promise<GitComparison> {
    const repositoryRoot = await this.getRepositoryRoot();
    const targetRevision = await this.resolveBranch(repositoryRoot, targetBranch);
    const baseRevision = await this.resolveRef(repositoryRoot, base.ref, base.name);
    const mergeBase = await this.findMergeBase(repositoryRoot, baseRevision, targetRevision);
    if (!mergeBase) {
      throw new ComparisonError(
        'no-merge-base',
        `Branches "${targetBranch}" and "${base.name}" have no merge base.`,
      );
    }

    const changes = await this.readRevisionChanges(
      repositoryRoot,
      mergeBase,
      targetRevision,
    );

    return {
      mode: 'branch',
      baseRevision: mergeBase,
      targetRevision,
      baseBranch: base.name,
      targetBranch,
      files: changes,
    };
  }

  async compareCommit(revision: string): Promise<GitComparison> {
    const repositoryRoot = await this.getRepositoryRoot();
    let commit: string;

    try {
      commit = await this.gitText(repositoryRoot, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${revision}^{commit}`,
      ]);
    } catch (error) {
      throw new ComparisonError(
        'invalid-commit',
        `Cannot resolve "${revision}" to a commit.`,
        error instanceof ComparisonError ? error.exitCode : undefined,
        { cause: error },
      );
    }

    const commitDetails = await this.gitText(repositoryRoot, ['cat-file', 'commit', commit]);
    const parent = commitDetails
      .split(/\r?\n/)
      .find((line) => line.startsWith('parent '))
      ?.slice('parent '.length);

    if (!parent) {
      throw new ComparisonError(
        'commit-without-parent',
        `Commit ${commit} has no parent to compare against.`,
      );
    }

    const changes = await this.readRevisionChanges(repositoryRoot, parent, commit);
    return {
      mode: 'commit',
      baseRevision: parent,
      targetRevision: commit,
      commit,
      files: changes,
    };
  }

  async getUncommittedChanges(): Promise<GitComparison> {
    const repositoryRoot = await this.getRepositoryRoot();
    await this.ensureNoUnmergedConflicts(repositoryRoot);
    const head = await this.resolveHead(repositoryRoot);
    const stagedChanges = await this.readNameStatusChanges(repositoryRoot, [
      'diff',
      '--cached',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      '--name-status',
      '-z',
      '--',
    ]);
    const unstagedChanges = await this.readNameStatusChanges(repositoryRoot, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      '--name-status',
      '-z',
      '--',
    ]);
    const untrackedPaths = await this.readUntrackedPaths(repositoryRoot);

    const files: FileChange[] = [];

    for (const change of stagedChanges) {
      files.push({
        ...change,
        layer: 'staged',
        previousContent: change.status === 'added' || !head
          ? undefined
          : await this.readBlobAtRevision(repositoryRoot, head, change.previousPath ?? change.path),
        currentContent: change.status === 'deleted'
          ? undefined
          : await this.readIndexBlob(repositoryRoot, change.path),
      });
    }

    for (const change of unstagedChanges) {
      files.push({
        ...change,
        layer: 'unstaged',
        previousContent: change.status === 'added'
          ? undefined
          : await this.readIndexBlob(repositoryRoot, change.previousPath ?? change.path),
        currentContent: change.status === 'deleted'
          ? undefined
          : await this.readWorkingTreeFile(repositoryRoot, change.path),
      });
    }

    for (const filePath of untrackedPaths) {
      files.push({
        path: filePath,
        status: 'added',
        layer: 'untracked',
        previousContent: undefined,
        currentContent: await this.readWorkingTreeFile(repositoryRoot, filePath),
      });
    }

    return {
      mode: 'uncommitted',
      baseRevision: head,
      files: combineStagedRenames(combineRenames(files)),
    };
  }

  /**
   * Reads files that are not part of a comparison, from a revision or else from the
   * working tree. The content of files that do not exist is undefined.
   */
  async readUnchangedFiles(
    filePaths: readonly string[],
    revision?: string,
  ): Promise<FileChange[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    const files: FileChange[] = [];
    for (const filePath of filePaths) {
      let content: Buffer | undefined;
      try {
        content = revision
          ? await this.readBlobAtRevision(repositoryRoot, revision, filePath)
          : await this.readWorkingTreeFile(repositoryRoot, filePath);
      } catch (error) {
        if (!(error instanceof ComparisonError)) {
          throw error;
        }
      }
      files.push({
        path: filePath,
        status: 'unchanged',
        previousContent: content,
        currentContent: content,
      });
    }
    return files;
  }

  /** Lists the commits of a branch, or of HEAD, including replaced ones that Git remembers. */
  async listKnownRevisions(branch?: string): Promise<string[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    const ref = branch ? `refs/heads/${branch}` : 'HEAD';
    const revisions = new Set<string>();
    for (const options of [[], ['--walk-reflogs']]) {
      const output = await this.git(repositoryRoot, [
        'log',
        '--no-show-signature',
        '--format=%H',
        ...options,
        ref,
        '--',
      ]);
      output.toString('utf8').split(/\r?\n/).filter(Boolean).forEach((revision) => {
        revisions.add(revision);
      });
    }
    return [...revisions];
  }

  private async getRepositoryRoot(): Promise<string> {
    const output = await this.gitText(this.repositoryPath, ['rev-parse', '--show-toplevel']);
    return path.resolve(output);
  }

  /** Returns undefined when the revisions have no history in common. */
  private async findMergeBase(
    repositoryRoot: string,
    first: string,
    second: string,
  ): Promise<string | undefined> {
    try {
      return await this.gitText(repositoryRoot, ['merge-base', first, second]);
    } catch (error) {
      if (error instanceof ComparisonError && error.exitCode === 1) {
        return undefined;
      }
      throw error;
    }
  }

  private async resolveBranch(repositoryRoot: string, branch: string): Promise<string> {
    return this.resolveRef(repositoryRoot, `refs/heads/${branch}`, branch);
  }

  private async resolveRef(repositoryRoot: string, ref: string, name: string): Promise<string> {
    try {
      await this.git(repositoryRoot, ['check-ref-format', ref]);
      return await this.gitText(repositoryRoot, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${ref}^{commit}`,
      ]);
    } catch (error) {
      throw new ComparisonError(
        'invalid-branch',
        `Cannot resolve branch "${name}".`,
        error instanceof ComparisonError ? error.exitCode : undefined,
        { cause: error },
      );
    }
  }

  private async resolveHead(repositoryRoot: string): Promise<string | undefined> {
    try {
      return await this.gitText(repositoryRoot, [
        'rev-parse',
        '--verify',
        '--quiet',
        'HEAD',
      ]);
    } catch (error) {
      if (error instanceof ComparisonError && error.exitCode === 1) {
        return undefined;
      }
      throw error;
    }
  }

  private async readRevisionChanges(
    repositoryRoot: string,
    baseRevision: string,
    targetRevision: string,
  ): Promise<FileChange[]> {
    const changes = await this.readNameStatusChanges(repositoryRoot, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      '--name-status',
      '-z',
      baseRevision,
      targetRevision,
      '--',
    ]);

    return Promise.all(changes.map(async (change) => ({
      ...change,
      previousContent: change.status === 'added'
        ? undefined
        : await this.readBlobAtRevision(
          repositoryRoot,
          baseRevision,
          change.previousPath ?? change.path,
        ),
      currentContent: change.status === 'deleted'
        ? undefined
        : await this.readBlobAtRevision(repositoryRoot, targetRevision, change.path),
    })));
  }

  private async readNameStatusChanges(
    repositoryRoot: string,
    args: readonly string[],
  ): Promise<GitChange[]> {
    const output = await this.git(repositoryRoot, args);
    const tokens = output.toString('utf8').split('\0');
    const changes: GitChange[] = [];

    for (let index = 0; index < tokens.length - 1;) {
      const statusToken = tokens[index++];
      const status = parseStatus(statusToken);
      if (!status) {
        throw new ComparisonError(
          'unsupported-change-status',
          `Git returned an unsupported change status: "${statusToken}".`,
        );
      }

      if (status.status === 'renamed' || status.status === 'copied') {
        const previousPath = tokens[index++];
        const filePath = tokens[index++];
        if (previousPath === undefined || filePath === undefined) {
          throw new ComparisonError(
            'git-command',
            'Git returned an incomplete rename or copy record.',
          );
        }
        changes.push({ path: filePath, previousPath, status: status.status });
      } else {
        const filePath = tokens[index++];
        if (filePath === undefined) {
          throw new ComparisonError(
            'git-command',
            'Git returned an incomplete file change record.',
          );
        }
        changes.push({ path: filePath, status: status.status });
      }
    }

    return changes;
  }

  private async readUntrackedPaths(repositoryRoot: string): Promise<string[]> {
    const output = await this.git(repositoryRoot, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
    ]);
    return output.toString('utf8').split('\0').filter((filePath) => filePath.length > 0);
  }

  private async ensureNoUnmergedConflicts(repositoryRoot: string): Promise<void> {
    const output = await this.git(repositoryRoot, ['ls-files', '-u', '-z']);
    if (output.length > 0) {
      throw new ComparisonError(
        'unmerged-conflicts',
        'Cannot collect uncommitted changes while the repository has unresolved merge conflicts.',
      );
    }
  }

  private async readBlobAtRevision(
    repositoryRoot: string,
    revision: string,
    filePath: string,
  ): Promise<Buffer> {
    const objectId = await this.gitText(repositoryRoot, [
      'rev-parse',
      '--verify',
      '--end-of-options',
      `${revision}:${filePath}`,
    ]);
    return this.git(repositoryRoot, ['cat-file', 'blob', objectId]);
  }

  private async readIndexBlob(repositoryRoot: string, filePath: string): Promise<Buffer> {
    const objectId = await this.gitText(repositoryRoot, [
      'rev-parse',
      '--verify',
      '--end-of-options',
      `:${filePath}`,
    ]);
    return this.git(repositoryRoot, ['cat-file', 'blob', objectId]);
  }

  private async readWorkingTreeFile(repositoryRoot: string, filePath: string): Promise<Buffer> {
    const absolutePath = path.resolve(repositoryRoot, filePath);
    const relativePath = path.relative(repositoryRoot, absolutePath);
    if (relativePath === '..'
      || relativePath.startsWith(`..${path.sep}`)
      || path.isAbsolute(relativePath)) {
      throw new ComparisonError(
        'working-tree-changed',
        `Git returned a path outside the repository: "${filePath}".`,
      );
    }

    try {
      const fileInfo = await lstat(absolutePath);
      if (fileInfo.isSymbolicLink()) {
        return Buffer.from(await readlink(absolutePath));
      }
      if (!fileInfo.isFile()) {
        throw new ComparisonError(
          'working-tree-changed',
          `Changed path "${filePath}" is no longer a file.`,
        );
      }
      return await readFile(absolutePath);
    } catch (error) {
      if (error instanceof ComparisonError) {
        throw error;
      }
      throw new ComparisonError(
        'working-tree-changed',
        `Cannot read changed path "${filePath}" from the working tree.`,
        undefined,
        { cause: error },
      );
    }
  }

  private async gitText(repositoryRoot: string, args: readonly string[]): Promise<string> {
    return (await this.git(repositoryRoot, args)).toString('utf8').trim();
  }

  private async git(repositoryRoot: string, args: readonly string[]): Promise<Buffer> {
    try {
      const result = await executeFile('git', [...args], {
        cwd: repositoryRoot,
        encoding: 'buffer',
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: '0',
        },
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
      });
      return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout);
    } catch (error) {
      const exitCode = getExitCode(error);
      const stderr = getStderr(error);
      const details = stderr || (error instanceof Error ? error.message : String(error));
      throw new ComparisonError(
        'git-command',
        `Git command failed: git ${args.join(' ')}${details ? `: ${details}` : ''}`,
        exitCode,
        { cause: error },
      );
    }
  }
}

function parseStatus(statusToken: string): { status: FileChangeStatus } | undefined {
  switch (statusToken[0]) {
    case 'A':
      return { status: 'added' };
    case 'C':
      return { status: 'copied' };
    case 'D':
      return { status: 'deleted' };
    case 'M':
      return { status: 'modified' };
    case 'R':
      return { status: 'renamed' };
    case 'T':
      return { status: 'type-changed' };
    default:
      return undefined;
  }
}

function getExitCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'number') {
    return error.code;
  }
  return undefined;
}

function getStderr(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'stderr' in error) {
    if (Buffer.isBuffer(error.stderr)) {
      return error.stderr.toString('utf8').trim();
    }
    if (typeof error.stderr === 'string') {
      return error.stderr.trim();
    }
  }
  return '';
}
