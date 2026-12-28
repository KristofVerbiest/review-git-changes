import path from 'node:path';
import * as vscode from 'vscode';
import { splitLines } from '../core/threadAnchor';
import { placeThreads, type ThreadPlacement } from '../review/threadPlacement';
import type { FileChange } from '../git/comparison';
import { decodeText, DiffContentStore } from '../core/diffContent';
import type { FileContents } from '../git/fileContents';
import type { ReviewCommentController } from './reviewComments';
import type { Review } from '../review/reviewSession';
import type { ReviewTarget } from '../storage/reviewIdentity';
import type { CommentFiles } from '../storage/commentFiles';
import { getFileNodes } from '../review/reviewTree';

export const diffScheme = 'review-git-changes-diff';

type Side = 'before' | 'after';

/** One side of a diff. */
interface ReviewDocument {
  readonly uri: vscode.Uri;
  readonly reviewKey: string;
  readonly path: string;
  readonly stagingState?: string;
  readonly side: Side;
  /** True for the file itself, which can be edited. Other documents are read-only. */
  readonly isWorkingFile: boolean;
}

/** What the URI of a read-only document says, to load it again after a restart. */
interface DiffQuery {
  readonly review: string;
  readonly target: ReviewTarget;
  readonly stagingState?: string;
  readonly side: Side;
}

export interface LoadedReview {
  readonly review: Review;
  readonly rootPath: string;
  /** Makes sure that the contents of a change are in the review, if it can be read. */
  loadContents(change: FileChange): Promise<void>;
}

/**
 * The documents that are shown in diffs, with their comments. A document keeps its URI, so
 * opening it again reuses its tab, and its content can be updated while it is open.
 *
 * This is a read-only file system, because VS Code does not reopen tabs with other virtual
 * documents after a restart.
 */
export class ReviewDocuments implements vscode.FileSystemProvider, vscode.Disposable {
  constructor(
    private readonly comments: ReviewCommentController,
    private readonly commentFiles: CommentFiles,
    /** Loads a review again, for a diff that VS Code restored. */
    private readonly loadReview: (target: ReviewTarget) => Promise<LoadedReview>,
  ) {}

  private readonly filesChanged = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.filesChanged.event;
  private readonly documents = new Map<string, ReviewDocument>();
  /** The last content from Git or disk. An open document can have newer content. */
  private readonly contents = new DiffContentStore();
  private readonly changeTimes = new Map<string, number>();
  private readonly restoring = new Map<string, Promise<LoadedReview>>();
  /** The current review, and the last state of other reviews with open documents. */
  private readonly reviews = new Map<string, Review>();
  private currentKey: string | undefined;

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { byteLength } = await this.readFile(uri);
    const mtime = this.changeTimes.get(uri.toString()) ?? 0;
    return { type: vscode.FileType.File, ctime: 0, mtime, size: byteLength };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    if (!this.documents.has(uri.toString())) {
      await this.restore(uri);
    }
    return Buffer.from(this.contents.get(uri.toString()));
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  createDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  writeFile(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  delete(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  rename(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  /** Returns a function that says whether a diff of a change is open now. */
  findOpenChanges(reviewKey: string): (change: FileChange) => boolean {
    const openIds = new Set([...this.documents.values()].map(getDocumentId));
    return (change) => (['before', 'after'] as const)
      .some((side) => openIds.has(getChangeId(reviewKey, change, side)));
  }

  /**
   * Prepares both sides of a change, so that a diff of them can be opened. The contents of
   * the change must be loaded.
   */
  addDiff(
    review: Review,
    change: FileChange,
    rootPath: string,
  ): { readonly before: vscode.Uri; readonly after: vscode.Uri } {
    const filePath = path.join(rootPath, change.path);
    const isWorkingFile = review.mode === 'local'
      && change.stagingState !== 'staged'
      // A symbolic link would open the file that it points to.
      && review.contents.get(change)?.isRegularFile === true;
    return {
      before: this.add(review, change, 'before'),
      after: this.add(review, change, 'after', isWorkingFile ? filePath : undefined),
    };
  }

  /** Updates the open documents and their comments to the current state of the review. */
  refresh(review: Review): void {
    this.currentKey = review.key;
    this.reviews.set(review.key, review);
    this.forgetUnusedReviews();
    const changes = getChangesById(review);
    for (const document of this.documents.values()) {
      const change = changes.get(getDocumentId(document));
      if (change) {
        this.updateContent(document, review.contents.get(change));
        // Another branch can be checked out since the document was opened.
        this.allowComments(document, review);
      }
    }
    this.showComments(review.key);
  }

  /** Shows the comments as they are stored now, in the open documents of every review. */
  refreshComments(): void {
    for (const reviewKey of this.reviews.keys()) {
      this.showComments(reviewKey);
    }
  }

  /** Places the threads of a review, using the text of documents that are being edited. */
  placeThreads(review: Review): Map<FileChange, ThreadPlacement[]> {
    const openTexts = new Map(vscode.workspace.textDocuments
      .filter(({ uri }) => this.documents.has(uri.toString()))
      .map((document) => [document.uri.toString(), document]));
    const documents = new Map([...this.documents.values()]
      .map((document) => [getDocumentId(document), document]));
    const getContent = (change: FileChange, side: Side): Buffer | undefined => {
      const document = documents.get(getChangeId(review.key, change, side));
      const openText = document && openTexts.get(document.uri.toString());
      return openText
        ? Buffer.from(openText.getText())
        : getSide(review.contents.get(change), side);
    };

    const changes = getChanges(review);
    const current = changes.map((change) => ({
      ...change,
      beforeContent: getContent(change, 'before'),
      afterContent: getContent(change, 'after'),
      isUnknown: !review.contents.has(change),
    }));
    const placements = placeThreads(
      this.commentFiles.getThreads(review.repositoryPath),
      current,
      review.commentBranches,
    );
    return new Map(changes.flatMap((change, index) => {
      const threads = placements.get(current[index]);
      return threads ? [[change, threads] as const] : [];
    }));
  }

  documentOpened(document: vscode.TextDocument): void {
    const opened = this.documents.get(document.uri.toString());
    if (opened) {
      this.showComments(opened.reviewKey);
    }
  }

  documentChanged(event: vscode.TextDocumentChangeEvent): void {
    const document = this.documents.get(event.document.uri.toString());
    if (!document || event.contentChanges.length === 0) {
      return;
    }
    // VS Code moves the comments on the screen, but does not report their new lines.
    this.comments.moveThreads(document.uri, event.contentChanges);
    if (!document.isWorkingFile) {
      this.showComments(document.reviewKey);
    }
  }

  documentClosed(document: vscode.TextDocument): void {
    // VS Code also reports a document as closed when only its language changes.
    if (vscode.workspace.textDocuments.includes(document)) {
      return;
    }
    const uriKey = document.uri.toString();
    this.documents.delete(uriKey);
    this.contents.release(uriKey);
    this.changeTimes.delete(uriKey);
    this.comments.disposeDocument(document.uri);
    this.forgetUnusedReviews();
  }

  dispose(): void {
    this.filesChanged.dispose();
  }

  /**
   * Adds the diff of a read-only document again. This is needed after a restart, or when
   * the document was closed just before it was opened again.
   */
  private async restore(uri: vscode.Uri): Promise<void> {
    const { review: reviewKey, target, stagingState, side } = JSON.parse(uri.query) as DiffQuery;
    // VS Code asks for both sides at once, but the review only has to be loaded once.
    let loading = this.restoring.get(reviewKey);
    if (!loading) {
      loading = this.loadReview(target).finally(() => this.restoring.delete(reviewKey));
      this.restoring.set(reviewKey, loading);
    }
    const { review, rootPath, loadContents } = await loading;
    const change = getChangesById(review)
      .get(getChangeId(reviewKey, { path: uri.path.slice(1), stagingState }, side));
    if (!change) {
      throw vscode.FileSystemError.FileNotFound('Change is no longer in the review');
    }
    await loadContents(change);
    if (!review.contents.has(change)) {
      throw vscode.FileSystemError.Unavailable(change.problem ?? 'Cannot read this file');
    }
    if (!this.reviews.has(reviewKey)) {
      this.reviews.set(reviewKey, review);
    }
    this.addDiff(review, change, rootPath);
    if (!this.documents.has(uri.toString())) {
      this.add(review, change, side);
    }
    this.showComments(reviewKey);
  }

  private forgetUnusedReviews(): void {
    const usedKeys = new Set([...this.documents.values()].map(({ reviewKey }) => reviewKey));
    for (const key of this.reviews.keys()) {
      if (key !== this.currentKey && !usedKeys.has(key)) {
        this.reviews.delete(key);
      }
    }
  }

  private add(
    review: Review,
    change: FileChange,
    side: Side,
    workingFilePath?: string,
  ): vscode.Uri {
    const uri = workingFilePath === undefined
      ? createDiffUri(review, change, side)
      : vscode.Uri.file(workingFilePath);
    const document: ReviewDocument = {
      uri,
      reviewKey: review.key,
      path: change.path,
      stagingState: change.stagingState,
      side,
      isWorkingFile: workingFilePath !== undefined,
    };
    this.documents.set(uri.toString(), document);
    this.updateContent(document, review.contents.get(change));
    this.allowComments(document, review);
    return uri;
  }

  private allowComments({ uri, path: filePath, side }: ReviewDocument, review: Review): void {
    this.comments.attach(uri, {
      repositoryPath: review.repositoryPath,
      branch: review.branch,
      path: filePath,
      side,
      getText: () => this.getText(uri),
    });
  }

  private updateContent(document: ReviewDocument, contents: FileContents | undefined): void {
    const text = contents && decodeText(getSide(contents, document.side));
    if (text === undefined) {
      return;
    }
    const uriKey = document.uri.toString();
    if (this.contents.set(uriKey, text) && !document.isWorkingFile) {
      this.changeTimes.set(uriKey, Date.now());
      this.filesChanged.fire([{ type: vscode.FileChangeType.Changed, uri: document.uri }]);
    }
  }

  private showComments(reviewKey: string): void {
    const review = this.reviews.get(reviewKey);
    if (!review) {
      return;
    }
    const placements = this.placeThreads(review);
    const changes = getChangesById(review);
    for (const document of this.documents.values()) {
      const change = changes.get(getDocumentId(document));
      if (change) {
        this.comments.showThreads(
          document.uri,
          (placements.get(change) ?? []).filter(({ thread }) => thread.side === document.side),
          splitLines(this.getText(document.uri)),
        );
      }
    }
  }

  private getText(uri: vscode.Uri): string {
    const uriKey = uri.toString();
    return vscode.workspace.textDocuments
      .find((document) => document.uri.toString() === uriKey)?.getText()
      ?? this.contents.get(uriKey);
  }
}

function createDiffUri(review: Review, change: FileChange, side: Side): vscode.Uri {
  const query: DiffQuery = {
    review: review.key,
    target: review.target,
    stagingState: change.stagingState,
    side,
  };
  return vscode.Uri.from({
    scheme: diffScheme,
    path: `/${change.path}`,
    query: JSON.stringify(query),
  });
}

function getSide(contents: FileContents | undefined, side: Side): Buffer | undefined {
  return side === 'before' ? contents?.beforeContent : contents?.afterContent;
}

function getChanges(review: Review): FileChange[] {
  return [...getFileNodes(review.tree), ...review.commentedFiles].map(({ change }) => change);
}

function getChangesById(review: Review): Map<string, FileChange> {
  return new Map(getChanges(review).flatMap((change) =>
    (['before', 'after'] as const).map((side) =>
      [getChangeId(review.key, change, side), change] as const)));
}

function getDocumentId({ reviewKey, side, ...document }: ReviewDocument): string {
  return getChangeId(reviewKey, document, side);
}

/** Staged changes are separate. A file has only one of the other staging states at a time. */
function getChangeId(
  reviewKey: string,
  { path: filePath, stagingState }: { readonly path: string; readonly stagingState?: string },
  side: Side,
): string {
  return JSON.stringify([reviewKey, filePath, stagingState === 'staged', side]);
}
