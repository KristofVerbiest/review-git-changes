import { TextDecoder } from 'node:util';

/**
 * The binary images that VS Code can preview. SVG is left out because it is text: a diff of a folder
 * shows it like that, although a diff of only that file shows the image.
 */
const imagePattern = /\.(jpe?g|jpe|png|bmp|gif|ico|webp|avif)$/i;

export class DiffContentStore {
  private readonly contentByUri = new Map<string, Buffer>();

  /** Returns whether this replaces other content. */
  set(uri: string, content: Buffer): boolean {
    const previous = this.contentByUri.get(uri);
    this.contentByUri.set(uri, content);
    return previous !== undefined && !previous.equals(content);
  }

  has(uri: string): boolean {
    return this.contentByUri.has(uri);
  }

  get(uri: string): Buffer {
    const content = this.contentByUri.get(uri);
    if (content === undefined) {
      throw new Error('Diff is no longer available');
    }
    return content;
  }

  release(uri: string): void {
    this.contentByUri.delete(uri);
  }
}

export function isDiffContentSupported(content: Buffer | undefined): boolean {
  return decodeText(content) !== undefined;
}

/** Git can convert line endings, so these are ignored when comparing text. */
export function normalizeLineEndings(content: Buffer): Buffer {
  return content.includes(0) || !content.includes('\r\n')
    ? content
    : Buffer.from(content.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

/** Says whether both sides can be shown in a diff. */
export function areContentsSupported({ beforeContent, afterContent }: {
  readonly beforeContent: Buffer | undefined;
  readonly afterContent: Buffer | undefined;
}): boolean {
  return isDiffContentSupported(beforeContent) && isDiffContentSupported(afterContent);
}

export function isImagePath(filePath: string): boolean {
  return imagePattern.test(filePath);
}

/**
 * Says whether a change can be shown as images. The content counts too, because a file with the
 * name of an image can be text, such as a pointer of Git LFS.
 */
export function areImages(filePath: string, { beforeContent, afterContent }: {
  readonly beforeContent: Buffer | undefined;
  readonly afterContent: Buffer | undefined;
}): boolean {
  const sides = [beforeContent, afterContent].filter((content) => content !== undefined);
  return isImagePath(filePath)
    && sides.length > 0
    && sides.every((content) => !isDiffContentSupported(content));
}

/** Returns undefined for binary or non-UTF-8 content. */
export function decodeText(content: Buffer | undefined): string | undefined {
  const bytes = content ?? Buffer.alloc(0);
  if (bytes.includes(0)) {
    return undefined;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      return undefined;
    }
    throw error;
  }
}
