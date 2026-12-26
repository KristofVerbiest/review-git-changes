import type { WebviewMessage } from '../src/vscode/webviewMessages';

/** What the view remembers while it is hidden. */
interface ViewState {
  readonly selectedKey?: string;
  readonly collapsedKeys?: readonly string[];
  /** The groups that start closed, but that the user opened. */
  readonly expandedKeys?: readonly string[];
}

declare global {
  /** Provided by VS Code in every webview. */
  function acquireVsCodeApi(): {
    postMessage(message: WebviewMessage): void;
    getState(): ViewState | undefined;
    setState(state: ViewState): void;
  };
}
