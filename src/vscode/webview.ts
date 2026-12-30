import * as vscode from 'vscode';

export function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): string {
  const nonce = createNonce();
  const codiconsCssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css'),
  );
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'review.css'),
  );
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'review.js'),
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}' ${webview.cspSource}; font-src ${webview.cspSource}; img-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${codiconsCssUri}">
  <link rel="stylesheet" href="${styleUri}">
</head>
<body>
  <div id="controls">
    <select id="mode" aria-label="Review mode">
      <option value="local">Local changes</option>
      <option value="branch">Branch</option>
    </select>
    <button id="target-branch" type="button" aria-haspopup="dialog" aria-expanded="false" hidden>
      <span></span>
      <span class="active-branch" hidden>active</span>
      <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
    </button>
    <div id="branch-picker" role="dialog" hidden>
      <input id="branch-search" type="text" role="combobox" aria-label="Search branches" placeholder="Search branches" aria-controls="branch-list" aria-haspopup="tree" aria-expanded="true" aria-autocomplete="list" spellcheck="false">
      <div id="branch-list" role="tree" aria-label="Branches" tabindex="-1"></div>
      <div id="branch-status" role="status">
        <span></span>
        <button id="fetch-again" class="link" type="button">Try again</button>
      </div>
    </div>
    <div id="view-config-menu" role="menu" aria-label="View config" hidden></div>
  </div>
  <div id="branch-base" hidden>
    <span id="base-name"></span>
    <button id="change-base" class="link" type="button" aria-label="Change the branch to compare with">Change</button>
  </div>
  <div id="warning" role="status" hidden></div>
  <div id="invalid-view-config" role="status" hidden>
    <span></span>
    <button class="link" type="button">Open</button>
  </div>
  <div id="workspace-notice" role="status" hidden>
    <div>
      <span></span>
      <button class="link" type="button" aria-label="Show local changes">Show</button>
    </div>
  </div>
  <div id="status" role="status" aria-live="polite"></div>
  <div id="comments" role="status">
    <div id="review-comments" hidden>
      <span class="codicon codicon-comment-discussion" aria-hidden="true"></span>
      <span class="comment-text"></span>
      <button class="icon-button" type="button" title="Previous Comment" aria-label="Previous Comment"><span class="codicon codicon-arrow-up" aria-hidden="true"></span></button>
      <button class="icon-button" type="button" title="Next Comment" aria-label="Next Comment"><span class="codicon codicon-arrow-down" aria-hidden="true"></span></button>
      <button class="icon-button" type="button" title="Copy Path for Your Agent" aria-label="Copy Path of the Comments for Your Agent"><span class="codicon codicon-link" aria-hidden="true"></span></button>
      <button class="icon-button" type="button" title="Delete All" aria-label="Delete All"><span class="codicon codicon-trash" aria-hidden="true"></span></button>
    </div>
    <div id="copied-path" hidden>
      <span class="comment-text"></span>
      <button class="link" type="button" aria-label="Dismiss the message about the copied path">Dismiss</button>
    </div>
    <div id="switched-comments" hidden>
      <span class="comment-text"></span>
      <button class="link" type="button" aria-label="Dismiss the message about another branch">Dismiss</button>
    </div>
    <div id="unreadable-comments" hidden></div>
    <div id="deleted-comments" hidden>
      <span class="comment-text"></span>
      <button class="link" type="button">Undo</button>
      <button class="link" type="button" aria-label="Dismiss the message about deleted comments">Dismiss</button>
    </div>
  </div>
  <div id="tree"></div>
  <div id="tooltip" role="tooltip" hidden></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function createNonce(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  for (let index = 0; index < 32; index++) {
    nonce += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return nonce;
}
