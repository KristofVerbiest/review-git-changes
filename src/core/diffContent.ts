import { TextDecoder } from 'node:util';

export class DiffContentStore {
  private readonly contentByUri = new Map<string, string>();

  /** Returns whether this replaces other content. */
  set(uri: string, text: string): boolean {
    const previous = this.contentByUri.get(uri);
    this.contentByUri.set(uri, text);
    return previous !== undefined && previous !== text;
  }

  get(uri: string): string {
    const content = this.contentByUri.get(uri);
    if (content === undefined) {
      throw new Error('The requested review diff content is no longer available.');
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
export function areContentsSupported({ previousContent, currentContent }: {
  readonly previousContent: Buffer | undefined;
  readonly currentContent: Buffer | undefined;
}): boolean {
  return isDiffContentSupported(previousContent) && isDiffContentSupported(currentContent);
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
