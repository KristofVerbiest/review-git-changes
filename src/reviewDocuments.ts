import { lstat } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { splitLines } from './commentAnchor';
import { placeThreads, type PlacedThread } from './commentPlacement';
import type { FileChange } from './comparison';
import { decodeText, DiffContentStore } from './diffContent';
import type { ReviewCommentController } from './reviewComments';
import type { Review } from './reviewSession';
import type { ReviewStorage } from './reviewStorage';
import { getFileNodes } from './reviewTree';

export const diffScheme = 'review-git-changes-diff';

type Side = 'before' | 'after';

/** One side of a diff. */
interface ReviewDocument {
  readonly uri: vscode.Uri;
  readonly reviewKey: string;
  readonly path: string;
  readonly layer?: string;
  readonly side: Side;
  /** True for the file itself, which can be edited. Other documents are read-only. */
  readonly isWorkingFile: boolean;
}

/**
 * The documents that are shown in diffs, with their comments. A document keeps its URI, so
 * opening it again reuses its tab, and its content can be updated while it is open.
 */
export class ReviewDocuments implements vscode.TextDocumentContentProvider, vscode.Disposable {
  constructor(
    private readonly comments: ReviewCommentController,
    private readonly storage: ReviewStorage,
  ) {}

  private readonly contentChanged = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.contentChanged.event;
  private readonly documents = new Map<string, ReviewDocument>();
  /** The last content from Git or disk. An open document can have newer content. */
  private readonly contents = new DiffContentStore();
  private review: Review | undefined;

  provideTextDocumentContent(uri: vscode.Uri): string {
    if (!this.documents.has(uri.toString())) {
      this.restore(uri);
    }
    return this.contents.get(uri.toString());
  }

  /** Prepares both sides of a change, so that a diff of them can be opened. */
  async addDiff(
    review: Review,
    change: FileChange,
    rootPath: string,
  ): Promise<{ readonly before: vscode.Uri; readonly after: vscode.Uri }> {
    const filePath = path.join(rootPath, change.path);
    const isWorkingFile = review.mode === 'uncommitted'
      && change.layer !== 'staged'
      && change.currentContent !== undefined
      // A symbolic link would open the file that it points to.
      && await lstat(filePath).then((stat) => stat.isFile(), () => false);
    return {
      before: this.add(review, change, 'before'),
      after: this.add(review, change, 'after', isWorkingFile ? filePath : undefined),
    };
  }

  /** Updates the open documents and their comments to the current state of the review. */
  refresh(review: Review): void {
    this.review = review;
    const changes = getChangesById(review);
    for (const document of this.documents.values()) {
      const change = changes.get(getDocumentId(document));
      if (change) {
        this.updateContent(document, change);
      }
    }
    this.showComments();
  }

  /** Places the threads of a review, using the text of documents that are being edited. */
  placeThreads(review: Review): Map<FileChange, PlacedThread[]> {
    const openTexts = new Map(vscode.workspace.textDocuments
      .filter(({ uri }) => this.documents.has(uri.toString()))
      .map((document) => [document.uri.toString(), document]));
    const documents = new Map([...this.documents.values()]
      .map((document) => [getDocumentId(document), document]));
    const getContent = (change: FileChange, side: Side): Buffer | undefined => {
      const document = documents.get(getChangeId(review.key, change, side));
      const openText = document && openTexts.get(document.uri.toString());
      return openText ? Buffer.from(openText.getText()) : getSide(change, side);
    };

    const changes = getChanges(review);
    const current = changes.map((change): FileChange => ({
      ...change,
      previousContent: getContent(change, 'before'),
      currentContent: getContent(change, 'after'),
    }));
    const placed = placeThreads(this.storage.getThreads(review.key), current);
    return new Map(changes.flatMap((change, index) => {
      const threads = placed.get(current[index]);
      return threads ? [[change, threads] as const] : [];
    }));
  }

  documentOpened(document: vscode.TextDocument): void {
    if (this.documents.has(document.uri.toString())) {
      this.showComments();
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
      this.showComments();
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
    this.comments.disposeDocument(document.uri);
  }

  dispose(): void {
    this.contentChanged.dispose();
  }

  /** Adds a read-only document again, if it was closed just before it was opened again. */
  private restore(uri: vscode.Uri): void {
    const { review } = this;
    for (const change of review ? getChanges(review) : []) {
      for (const side of ['before', 'after'] as const) {
        if (review && createDiffUri(review.key, change, side).toString() === uri.toString()) {
          this.add(review, change, side);
        }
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
      ? createDiffUri(review.key, change, side)
      : vscode.Uri.file(workingFilePath);
    const document: ReviewDocument = {
      uri,
      reviewKey: review.key,
      path: change.path,
      layer: change.layer,
      side,
      isWorkingFile: workingFilePath !== undefined,
    };
    this.documents.set(uri.toString(), document);
    this.updateContent(document, change);
    this.comments.attach(uri, { ...document, getText: () => this.getText(uri) });
    return uri;
  }

  private updateContent(document: ReviewDocument, change: FileChange): void {
    const text = decodeText(getSide(change, document.side));
    if (text !== undefined
      && this.contents.set(document.uri.toString(), text)
      && !document.isWorkingFile) {
      this.contentChanged.fire(document.uri);
    }
  }

  private showComments(): void {
    const { review } = this;
    if (!review) {
      return;
    }
    const placed = this.placeThreads(review);
    const changes = getChangesById(review);
    for (const document of this.documents.values()) {
      const change = changes.get(getDocumentId(document));
      if (change) {
        this.comments.showThreads(
          document.uri,
          (placed.get(change) ?? []).filter(({ thread }) => thread.side === document.side),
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

function createDiffUri(reviewKey: string, change: FileChange, side: Side): vscode.Uri {
  return vscode.Uri.from({
    scheme: diffScheme,
    path: `/${change.path}`,
    query: JSON.stringify({ review: reviewKey, layer: change.layer, side }),
  });
}

function getSide(change: FileChange, side: Side): Buffer | undefined {
  return side === 'before' ? change.previousContent : change.currentContent;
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

/** Staged changes are separate. A file has only one of the other layers at a time. */
function getChangeId(
  reviewKey: string,
  { path: filePath, layer }: { readonly path: string; readonly layer?: string },
  side: Side,
): string {
  return JSON.stringify([reviewKey, filePath, layer === 'staged', side]);
}
