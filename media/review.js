const vscode = acquireVsCodeApi();
const mode = document.getElementById('mode');
const targetBranch = document.getElementById('target-branch');
const branchBase = document.getElementById('branch-base');
const baseName = document.getElementById('base-name');
const changeBase = document.getElementById('change-base');
const commit = document.getElementById('commit');
const warning = document.getElementById('warning');
const status = document.getElementById('status');
const tree = document.getElementById('tree');
let selectedKey = vscode.getState()?.selectedKey;

function updateVisibility() {
  targetBranch.hidden = mode.value !== 'branch';
  branchBase.hidden = mode.value !== 'branch';
  commit.hidden = mode.value !== 'commit';
}

function setOptions(select, items, selected, getValue, getLabel) {
  const previous = select.value;
  select.replaceChildren();
  for (const item of items) {
    const option = document.createElement('option');
    option.value = getValue(item);
    option.textContent = getLabel(item);
    select.append(option);
  }
  select.value = items.some((item) => getValue(item) === selected) ? selected : previous;
  if (!select.value && items.length) select.selectedIndex = 0;
}

function selectRow(row) {
  tree.querySelectorAll('.selected').forEach((selected) => {
    selected.classList.remove('selected');
    selected.removeAttribute('aria-selected');
  });
  selectedKey = row.dataset.treeKey;
  row.classList.add('selected');
  row.setAttribute('aria-selected', 'true');
  vscode.setState({ selectedKey });
}

function renderNodes(nodes, parent, depth = 0, reviewable = true) {
  const list = document.createElement('ul');
  for (const node of nodes) {
    const item = document.createElement('li');
    if (node.kind !== 'file') {
      const isGroup = node.kind === 'comments';
      const directoryRow = document.createElement('div');
      directoryRow.className = 'directory-row';
      if (!isGroup) directoryRow.append(createReviewCheckbox(node, depth));
      const details = document.createElement('details');
      details.className = 'directory-details';
      details.open = true;
      const summary = document.createElement('summary');
      summary.dataset.treeKey = node.id;
      summary.style.setProperty('--row-indent', (depth * 16) + 'px');
      summary.setAttribute('aria-selected', String(node.id === selectedKey));
      if (node.id === selectedKey) summary.classList.add('selected');
      const label = document.createElement('span');
      label.className = 'directory-label';
      label.textContent = node.label;
      if (isGroup) {
        label.title = 'Files without changes in this review that still have open comments';
      } else {
        label.dataset.path = node.path;
        label.title = 'Open all changed files in this folder';
      }
      summary.append(label);
      details.append(summary);
      renderNodes(node.children, details, depth + 1, !isGroup);
      directoryRow.append(details);
      item.append(directoryRow);
    } else {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.dataset.id = node.id;
      row.dataset.treeKey = node.id;
      row.dataset.unsupported = String(node.unsupported);
      row.dataset.status = node.status;
      row.style.setProperty('--row-indent', (depth * 16) + 'px');
      row.setAttribute('aria-selected', String(node.id === selectedKey));
      if (node.id === selectedKey) row.classList.add('selected');
      if (reviewable) row.append(createReviewCheckbox(node, depth));
      const button = document.createElement('button');
      button.className = 'file';
      button.type = 'button';
      button.title = node.path;
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = node.label;
      if (node.unsupported) {
        const warning = document.createElement('span');
        warning.className = 'unsupported-warning';
        warning.textContent = '⚠';
        warning.title = 'Binary or non-UTF-8 file "' + node.path + '"; text diff is unavailable';
        warning.setAttribute('aria-label', warning.title);
        button.append(name, warning);
      } else {
        button.append(name);
      }
      const detail = document.createElement('span');
      detail.className = 'detail';
      if (node.layer === 'staged') {
        const layer = document.createElement('span');
        layer.className = 'layer-badge';
        layer.textContent = 'S';
        layer.title = 'Staged';
        layer.setAttribute('aria-label', layer.title);
        detail.append(layer);
      }
      const status = document.createElement('span');
      status.className = 'status';
      status.dataset.status = node.status;
      if (node.layer) status.dataset.layer = node.layer;
      status.textContent = node.status === 'unchanged' ? '' : node.status === 'added'
        ? (node.layer === 'untracked' ? 'U' : 'A')
        : ({ deleted: 'D', modified: 'M', renamed: 'R', copied: 'C', 'type-changed': 'T' }[node.status] ?? node.status.slice(0, 1).toUpperCase());
      status.title = node.status.charAt(0).toUpperCase() + node.status.slice(1)
        + (node.layer ? ' · ' + node.layer : '');
      status.setAttribute('aria-label', status.title);
      const counts = document.createElement('span');
      counts.className = 'line-counts';
      if (node.addedLines !== undefined && node.addedLines > 0) {
        const added = document.createElement('span');
        added.className = 'line-count added';
        added.textContent = '↑ ' + node.addedLines;
        added.title = node.addedLines + ' lines added';
        added.setAttribute('aria-label', added.title);
        counts.append(added);
      }
      if (node.removedLines !== undefined && node.removedLines > 0) {
        const removed = document.createElement('span');
        removed.className = 'line-count removed';
        removed.textContent = '↓ ' + node.removedLines;
        removed.title = node.removedLines + ' lines removed';
        removed.setAttribute('aria-label', removed.title);
        counts.append(removed);
      }
      appendCommentCount(detail, node.unresolvedComments, 'unresolved');
      appendCommentCount(detail, node.resolvedComments, 'resolved');
      detail.append(counts, status);
      row.append(button);
      if (node.status !== 'deleted') {
        const openFile = document.createElement('button');
        openFile.className = 'open-file';
        openFile.type = 'button';
        openFile.title = 'Open file';
        openFile.setAttribute('aria-label', 'Open ' + node.path);
        openFile.dataset.openFile = 'true';
        openFile.innerHTML = '<span class="codicon codicon-go-to-file" aria-hidden="true"></span>';
        row.append(openFile);
      }
      row.append(detail);
      item.append(row);
    }
    list.append(item);
  }
  parent.append(list);
}

function appendCommentCount(container, count, state) {
  if (count === 0) return;
  const badge = document.createElement('span');
  badge.className = 'comment-count ' + state;
  badge.title = count + ' ' + state + ' comment' + (count === 1 ? '' : 's')
    + '; click to open the diff';
  badge.setAttribute('aria-label', badge.title);
  const icon = document.createElement('span');
  icon.className = 'codicon codicon-comment-discussion';
  icon.setAttribute('aria-hidden', 'true');
  const value = document.createElement('span');
  value.textContent = String(count);
  badge.append(icon, value);
  container.append(badge);
}

function createReviewCheckbox(node, depth) {
  const wrapper = document.createElement('label');
  wrapper.className = 'review-checkbox';
  wrapper.style.transform = 'translateX(' + (-depth * 16) + 'px)';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.checkId = node.id;
  checkbox.checked = node.checked;
  checkbox.title = node.checked ? 'Mark as not reviewed' : 'Mark as reviewed';
  checkbox.setAttribute(
    'aria-label',
    'Mark ' + node.kind + ' "' + node.label + '" as '
      + (node.checked ? 'not reviewed' : 'reviewed'),
  );
  wrapper.append(checkbox, document.createElement('span'));
  return wrapper;
}

mode.addEventListener('change', () => {
  updateVisibility();
  vscode.postMessage({ type: 'mode', mode: mode.value });
});
targetBranch.addEventListener('change', sendSelection);
changeBase.addEventListener('click', () => vscode.postMessage({ type: 'changeBase' }));
commit.addEventListener('change', sendSelection);
tree.addEventListener('click', (event) => {
  const checkbox = event.target.closest('.review-checkbox input[data-check-id]');
  if (checkbox) {
    event.stopPropagation();
    vscode.postMessage({
      type: 'check',
      id: checkbox.dataset.checkId,
      checked: checkbox.checked
    });
    return;
  }

  const fileRow = event.target.closest('.file-row[data-id]');
  const openFile = event.target.closest('button[data-open-file]');
  if (fileRow) selectRow(fileRow);
  const summary = event.target.closest('summary[data-tree-key]');
  if (summary) selectRow(summary);
  if (openFile && fileRow) {
    event.stopPropagation();
    vscode.postMessage({ type: 'openFile', id: fileRow.dataset.id });
  } else if (fileRow && event.target.closest('.file') && fileRow.dataset.unsupported !== 'true') {
    vscode.postMessage({ type: 'open', id: fileRow.dataset.id, pinned: event.detail > 1 });
  }
  const label = event.target.closest('.directory-label');
  if (label) {
    event.preventDefault();
    const path = label.dataset.path;
    if (path !== undefined) vscode.postMessage({ type: 'openDirectory', path });
  }
});

function sendSelection() {
  vscode.postMessage({
    type: 'selection',
    targetBranch: targetBranch.value,
    commit: commit.value
  });
}

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'controls') {
    mode.value = message.mode;
    updateVisibility();
    setOptions(targetBranch, message.branches, message.targetBranch, (value) => value, (value) => value);
    targetBranch.title = targetBranch.value;
    baseName.textContent = message.base ? 'Compared with ' + message.base.name : '';
    baseName.title = baseName.textContent;
    setOptions(commit, message.commits, message.selectedCommit, (value) => value.revision, (value) => value.subject + ' — ' + value.revision.slice(0, 8));
    commit.setAttribute('aria-label', message.currentBranch ? 'Commit on ' + message.currentBranch : 'Commit');
  } else if (message.type === 'nodes') {
    tree.replaceChildren();
    renderNodes(message.nodes, tree);
  } else if (message.type === 'status') {
    status.textContent = message.message;
    warning.hidden = !message.warning;
    warning.textContent = message.warning ? '⚠ ' + message.warning.text : '';
    warning.title = message.warning ? message.warning.details : '';
  }
});

vscode.postMessage({ type: 'ready' });
