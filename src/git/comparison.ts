import path from 'node:path';
import { findBranchBase, listBranches, type BranchBase } from './branchBase';
import { areContentsSupported } from '../core/diffContent';
import {
  countLines,
  getWorkingFile,
  readContents,
  type FileContents,
  type ReadContents,
} from './fileContents';
import { ComparisonError, mapLimited, runGit, splitIntoChunks } from './gitCommand';
import { parseLineCounts, type LineChangeCounts } from './lineChanges';
import { canBeSimilarOnDisk, combineRenames, combineStagedRenames } from './renames';

export { ComparisonError };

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
  /** Where to read each side. Undefined when the file does not exist there. */
  readonly previous?: FileSource;
  readonly current?: FileSource;
  /** Undefined when the lines cannot be counted, such as for binary files. */
  readonly lineChanges?: LineChangeCounts;
  /** True for binary files. Other files can still turn out not to be UTF-8 when read. */
  readonly unsupported?: boolean;
  /** True for a submodule, or another repository inside this one. */
  readonly isRepository?: boolean;
  /** Says why the content of this file cannot be shown. */
  readonly problem?: string;
}

/** Tells where to read a file, so that its content is only loaded when needed. */
export interface FileSource {
  /** The object in Git, or undefined for the file in the working tree. */
  readonly objectId?: string;
  readonly isSubmodule?: boolean;
  /** Changes when the file in the working tree is saved. */
  readonly version?: string;
  readonly size?: number;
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

export interface CommitList {
  readonly commits: readonly CommitSummary[];
  /** True when the branch has older commits that are not listed. */
  readonly hasMore: boolean;
}

/** More paths than this could make a command too long. */
const pathsPerCommand = 50;
const binaryFilesPerRead = 20;
const submoduleMode = '160000';
const lineCountArgs = [
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--find-renames',
  // Git can convert line endings, so these do not count as changes.
  '--ignore-cr-at-eol',
  '--numstat',
  '-z',
];

export class GitComparisonEngine {
  constructor(private readonly repositoryPath: string) {}

  private repositoryRoot: string | undefined;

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

  /** Lists the latest commits of a branch, or of HEAD. */
  async listCommitsOnBranch(branch: string | undefined, limit: number): Promise<CommitList> {
    const repositoryRoot = await this.getRepositoryRoot();
    const revision = branch
      ? await this.resolveBranch(repositoryRoot, branch)
      : 'HEAD';
    const commits = await this.readCommits(repositoryRoot, revision, limit + 1);
    return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
  }

  /** Finds a commit that can be too old to be listed. Returns undefined if it is not on the branch. */
  async findCommitOnBranch(
    revision: string,
    branch: string | undefined,
  ): Promise<CommitSummary | undefined> {
    const repositoryRoot = await this.getRepositoryRoot();
    const tip = branch ? `refs/heads/${branch}` : 'HEAD';
    try {
      await this.git(repositoryRoot, ['merge-base', '--is-ancestor', revision, tip]);
      return (await this.readCommits(repositoryRoot, revision, 1))[0];
    } catch (error) {
      if (error instanceof ComparisonError) {
        return undefined;
      }
      throw error;
    }
  }

  private async readCommits(
    repositoryRoot: string,
    revision: string,
    limit: number,
  ): Promise<CommitSummary[]> {
    const output = await this.git(repositoryRoot, [
      'log',
      '--no-show-signature',
      `--max-count=${limit}`,
      '--format=%H%x09%s',
      revision,
      '--',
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

  /** Compares a commit with its first parent. The first commit has no base revision. */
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

    // The first commit is compared with an empty tree. Git always knows that object.
    const base = parent
      ?? await this.gitText(repositoryRoot, ['hash-object', '-t', 'tree', '--stdin']);
    const changes = await this.readRevisionChanges(repositoryRoot, base, commit);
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
    const [head] = await Promise.all([
      this.resolveHead(repositoryRoot),
      this.ensureNoUnmergedConflicts(repositoryRoot),
    ]);
    const layers = await Promise.all([
      this.readChanges(repositoryRoot, ['--cached'], 'staged'),
      this.readChanges(repositoryRoot, [], 'unstaged'),
      this.readUntrackedFiles(repositoryRoot),
    ]);
    const files = await this.combineUnstagedRenames(repositoryRoot, layers.flat());
    return {
      mode: 'uncommitted',
      baseRevision: head,
      files: combineStagedRenames(files),
    };
  }

  /**
   * Describes files that are not part of a comparison, in a revision or else in the
   * working tree. Files that do not exist have no sides.
   */
  async readUnchangedFiles(
    filePaths: readonly string[],
    revision?: string,
  ): Promise<FileChange[]> {
    const repositoryRoot = await this.getRepositoryRoot();
    const sources = revision
      ? await this.readTree(repositoryRoot, revision, filePaths)
      : new Map(await mapLimited(filePaths, async (filePath) =>
        [filePath, await describeWorkingFile(repositoryRoot, filePath)] as const));
    return filePaths.map((filePath) => {
      const source = sources.get(filePath);
      return {
        path: filePath,
        status: 'unchanged',
        previous: source,
        current: source,
        isRepository: source?.isSubmodule,
      };
    });
  }

  /** Reads both sides of changes. The result has an error for each one that cannot be read. */
  async readContents(changes: readonly FileChange[]): Promise<ReadContents> {
    return readContents(await this.getRepositoryRoot(), changes);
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
    this.repositoryRoot ??= path.resolve(
      await this.gitText(this.repositoryPath, ['rev-parse', '--show-toplevel']),
    );
    return this.repositoryRoot;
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

  private readRevisionChanges(
    repositoryRoot: string,
    baseRevision: string,
    targetRevision: string,
  ): Promise<FileChange[]> {
    return this.readChanges(repositoryRoot, [baseRevision, targetRevision]);
  }

  /** Lists the changes of a `git diff` with these arguments, without their content. */
  private async readChanges(
    repositoryRoot: string,
    compared: readonly string[],
    layer?: 'staged' | 'unstaged',
  ): Promise<FileChange[]> {
    const [changes, allCounts] = await Promise.all([
      this.readRawChanges(repositoryRoot, compared, layer),
      this.readLineCounts(repositoryRoot, compared).catch(ignoreGitError),
    ]);
    const counts: ReadonlyMap<string, LineChangeCounts | undefined | null> = allCounts
      ?? await this.readLineCountsPerFile(repositoryRoot, compared, changes);
    const counted = await mapLimited(changes, async (change): Promise<FileChange> => {
      const count = counts.get(change.path);
      if (count === null) {
        return { ...change, problem: 'Git cannot read the content of this file.' };
      }
      const current = layer === 'unstaged' && change.current && !change.isRepository
        ? await describeWorkingFile(repositoryRoot, change.path)
        : change.current;
      if (change.current && !current) {
        return { ...change, problem: 'This file cannot be read from the working tree.' };
      }
      const isBinary = counts.has(change.path) && count === undefined;
      return {
        ...change,
        current,
        // Git leaves out files where only the line endings changed.
        lineChanges: isBinary ? undefined : count ?? { added: 0, removed: 0 },
        unsupported: isBinary,
      };
    });
    return this.checkBinaryFiles(repositoryRoot, counted);
  }

  /** Text files can be marked as binary in `.gitattributes`. These can still be shown. */
  private async checkBinaryFiles(
    repositoryRoot: string,
    changes: readonly FileChange[],
  ): Promise<FileChange[]> {
    const checked = new Map<FileChange, FileChange>();
    const binary = changes.filter(({ unsupported }) => unsupported);
    for (const chunk of splitIntoChunks(binary, binaryFilesPerRead)) {
      for (const [change, contents] of await readContents(repositoryRoot, chunk)) {
        checked.set(change, contents instanceof ComparisonError
          ? { ...change, problem: contents.message }
          : { ...change, unsupported: !areContentsSupported(contents) });
      }
    }
    return changes.map((change) => checked.get(change) ?? change);
  }

  private async readRawChanges(
    repositoryRoot: string,
    compared: readonly string[],
    layer: 'staged' | 'unstaged' | undefined,
  ): Promise<FileChange[]> {
    const read = (
      config: readonly string[],
      renames: string,
    ): Promise<Buffer> => this.git(repositoryRoot, [
      ...config,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      renames,
      '--raw',
      '--no-abbrev',
      '-z',
      ...compared,
      '--',
    ]);
    // Git reads files to find renames, and to leave out files that were saved without changes.
    // That fails when one of them is damaged, so then do without.
    const output = await read([], '--find-renames').catch((error: unknown) =>
      read(['-c', 'diff.autoRefreshIndex=false'], '--no-renames').catch(() => { throw error; }));
    return parseRawChanges(output.toString('utf8')).map((change) => ({
      ...change,
      layer,
      // For a submodule, Git reports a commit here even if it has more changes than that.
      current: change.current && layer === 'unstaged'
        ? { isSubmodule: change.current.isSubmodule }
        : change.current,
    }));
  }

  private async readLineCounts(
    repositoryRoot: string,
    compared: readonly string[],
    filePaths: readonly string[] = [],
  ): Promise<Map<string, LineChangeCounts | undefined>> {
    const output = await this.git(repositoryRoot, [
      '--literal-pathspecs',
      ...lineCountArgs,
      ...compared,
      '--',
      ...filePaths,
    ]);
    return parseLineCounts(output.toString('utf8'));
  }

  /** Counts the lines of each file that Git can read. The others get null. */
  private async readLineCountsPerFile(
    repositoryRoot: string,
    compared: readonly string[],
    changes: readonly FileChange[],
  ): Promise<Map<string, LineChangeCounts | undefined | null>> {
    const counts = new Map<string, LineChangeCounts | undefined | null>();
    const read = async (files: readonly FileChange[]): Promise<void> => {
      const paths = files.flatMap(({ previousPath, path: filePath }) =>
        (previousPath ? [previousPath, filePath] : [filePath]));
      const found = await this.readLineCounts(repositoryRoot, compared, paths)
        .catch(ignoreGitError);
      if (found) {
        found.forEach((count, filePath) => counts.set(filePath, count));
      } else if (files.length === 1) {
        counts.set(files[0].path, null);
      } else {
        await mapLimited(files, (file) => read([file]));
      }
    };
    for (const chunk of splitIntoChunks(changes, pathsPerCommand)) {
      await read(chunk);
    }
    return counts;
  }

  private async readUntrackedFiles(repositoryRoot: string): Promise<FileChange[]> {
    const output = await this.git(repositoryRoot, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
    ]);
    const filePaths = output.toString('utf8').split('\0').filter(Boolean);
    return mapLimited(filePaths, async (filePath): Promise<FileChange> => {
      const change = { path: filePath, status: 'added', layer: 'untracked' } as const;
      if (filePath.endsWith('/')) {
        return {
          ...change,
          path: filePath.slice(0, -1),
          isRepository: true,
          problem: 'This folder is another Git repository, so its files are not listed.',
        };
      }
      try {
        const current = await describeWorkingFile(repositoryRoot, filePath);
        const added = await countLines(repositoryRoot, filePath);
        return {
          ...change,
          current,
          lineChanges: added === undefined ? undefined : { added, removed: 0 },
          unsupported: added === undefined,
        };
      } catch (error) {
        if (error instanceof ComparisonError) {
          return { ...change, problem: error.message };
        }
        throw error;
      }
    });
  }

  /** Combines files that were renamed without telling Git. This compares their content. */
  private async combineUnstagedRenames(
    repositoryRoot: string,
    files: readonly FileChange[],
  ): Promise<FileChange[]> {
    const canCompare = ({ problem, isRepository }: FileChange): boolean =>
      !problem && !isRepository;
    const deleted = files.filter((file) =>
      file.layer === 'unstaged' && file.status === 'deleted' && canCompare(file));
    const untracked = files.filter((file) => file.layer === 'untracked' && canCompare(file));
    if (deleted.length === 0 || untracked.length === 0) {
      return [...files];
    }
    const contents = new Map<FileChange, FileContents>();
    const read = async (changes: readonly FileChange[]): Promise<void> => {
      for (const [change, result] of await readContents(repositoryRoot, changes)) {
        if (!(result instanceof ComparisonError)) {
          contents.set(change, result);
        }
      }
    };
    await read(deleted);
    const sizes = [...contents.values()].map(({ previousContent }) => previousContent!.length);
    await read(untracked.filter(({ current }) =>
      sizes.some((size) => canBeSimilarOnDisk(size, current?.size ?? 0))));

    return mapLimited(combineRenames(files, contents), async (file) => {
      if (file.layer !== 'unstaged' || file.status !== 'renamed'
        || file.lineChanges || file.unsupported || !file.previous?.objectId) {
        return file;
      }
      const counts = await this.readLineCounts(
        repositoryRoot,
        [file.previous.objectId],
        [file.path],
      ).catch(ignoreGitError);
      return counts
        ? { ...file, lineChanges: counts.get(file.path) ?? { added: 0, removed: 0 } }
        : file;
    });
  }

  /** Finds files in a revision. */
  private async readTree(
    repositoryRoot: string,
    revision: string,
    filePaths: readonly string[],
  ): Promise<Map<string, FileSource>> {
    const sources = new Map<string, FileSource>();
    for (const chunk of splitIntoChunks(filePaths, pathsPerCommand)) {
      const output = await this.git(repositoryRoot, [
        '--literal-pathspecs',
        'ls-tree',
        '-z',
        '--full-tree',
        revision,
        '--',
        ...chunk,
      ]);
      for (const [, type, objectId, filePath] of output.toString('utf8')
        .matchAll(/\d+ (\w+) (\w+)\t([^\0]+)\0/g)) {
        if (type !== 'tree') {
          sources.set(filePath, { objectId, isSubmodule: type === 'commit' });
        }
      }
    }
    return sources;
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

  private async gitText(repositoryRoot: string, args: readonly string[]): Promise<string> {
    return (await this.git(repositoryRoot, args)).toString('utf8').trim();
  }

  private git(repositoryRoot: string, args: readonly string[]): Promise<Buffer> {
    return runGit(repositoryRoot, args);
  }
}

function ignoreGitError(error: unknown): undefined {
  if (!(error instanceof ComparisonError)) {
    throw error;
  }
}

/** Returns undefined when there is no file at this path. */
async function describeWorkingFile(
  repositoryRoot: string,
  filePath: string,
): Promise<FileSource | undefined> {
  const file = await getWorkingFile(repositoryRoot, filePath).catch(ignoreGitError);
  return file && { version: file.version, size: file.size };
}

/** Reads the output of `git diff --raw --no-abbrev -z`. */
function parseRawChanges(output: string): FileChange[] {
  const tokens = output.split('\0');
  const changes: FileChange[] = [];
  for (let index = 0; index < tokens.length - 1;) {
    const [previousMode, currentMode, previousId, currentId, statusToken = ''] =
      tokens[index++].slice(1).split(' ');
    const status = parseStatus(statusToken);
    if (!status) {
      throw new ComparisonError(
        'unsupported-change-status',
        `Git returned an unsupported change status: "${statusToken}".`,
      );
    }
    const previousPath = status === 'renamed' || status === 'copied' ? tokens[index++] : undefined;
    const filePath = tokens[index++];
    if (!filePath) {
      throw new ComparisonError('git-command', 'Git returned an incomplete file change record.');
    }
    const toSource = (mode: string, objectId: string): FileSource =>
      ({ objectId, isSubmodule: mode === submoduleMode });
    changes.push({
      path: filePath,
      previousPath,
      status,
      previous: status === 'added' ? undefined : toSource(previousMode, previousId),
      current: status === 'deleted' ? undefined : toSource(currentMode, currentId),
      isRepository: [previousMode, currentMode].includes(submoduleMode),
    });
  }
  return changes;
}

function parseStatus(statusToken: string): FileChangeStatus | undefined {
  switch (statusToken[0]) {
    case 'A':
      return 'added';
    case 'C':
      return 'copied';
    case 'D':
      return 'deleted';
    case 'M':
      return 'modified';
    case 'R':
      return 'renamed';
    case 'T':
      return 'type-changed';
    default:
      return undefined;
  }
}
