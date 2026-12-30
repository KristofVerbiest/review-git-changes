/**
 * @import { RenamedPath } from '../src/git/renames'
 * @import { RemoteStatus } from '../src/git/branchBase'
 * @import { CommentLine } from '../src/review/commentSummary'
 * @import { ThreadRow } from '../src/review/threadList'
 * @import { ComparisonMode, FileChangeStatus, StagingState } from '../src/git/comparison'
 * @import {
 *   BranchList, BranchPurpose, SerializedTreeNode, ViewComments, ViewConfigList, ViewControls,
 *   ViewMessage, ViewStatus, WebviewMessage,
 * } from '../src/vscode/webviewMessages'
 */

const vscode = acquireVsCodeApi();
const mode = /** @type {HTMLSelectElement} */ (document.getElementById('mode'));
const targetBranch = /** @type {HTMLButtonElement} */ (document.getElementById('target-branch'));
const branchBase = /** @type {HTMLElement} */ (document.getElementById('branch-base'));
const baseName = /** @type {HTMLElement} */ (document.getElementById('base-name'));
const changeBase = /** @type {HTMLElement} */ (document.getElementById('change-base'));
const branchPicker = /** @type {HTMLElement} */ (document.getElementById('branch-picker'));
const branchSearch = /** @type {HTMLInputElement} */ (document.getElementById('branch-search'));
const branchList = /** @type {HTMLElement} */ (document.getElementById('branch-list'));
const branchStatus = /** @type {HTMLElement} */ (document.getElementById('branch-status'));
const fetchAgain = /** @type {HTMLElement} */ (document.getElementById('fetch-again'));
const viewConfigMenu = /** @type {HTMLElement} */ (document.getElementById('view-config-menu'));
const warning = /** @type {HTMLElement} */ (document.getElementById('warning'));
const invalidViewConfig = /** @type {HTMLElement} */ (document.getElementById('invalid-view-config'));
const workspaceNotice = /** @type {HTMLElement} */ (document.getElementById('workspace-notice'));
const comments = /** @type {HTMLElement} */ (document.getElementById('comments'));
const reviewComments = /** @type {HTMLElement} */ (document.getElementById('review-comments'));
const copiedPath = /** @type {HTMLElement} */ (document.getElementById('copied-path'));
const switchedComments = /** @type {HTMLElement} */ (document.getElementById('switched-comments'));
const unreadableComments = /** @type {HTMLElement} */ (document.getElementById('unreadable-comments'));
const deletedComments = /** @type {HTMLElement} */ (document.getElementById('deleted-comments'));
const status = /** @type {HTMLElement} */ (document.getElementById('status'));
const tree = /** @type {HTMLElement} */ (document.getElementById('tree'));
const tooltip = /** @type {HTMLElement} */ (document.getElementById('tooltip'));
const tooltipDelay = 500;
const tooltipMargin = 8;
let mouseX = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let tooltipTimer;
let selectedKey = vscode.getState()?.selectedKey;
const collapsedKeys = new Set(vscode.getState()?.collapsedKeys);
/** Groups can start closed, so it is also remembered which of those the user opened. */
const expandedKeys = new Set(vscode.getState()?.expandedKeys);

/**
 * Events and the focus are always on elements in this view.
 * @param {EventTarget | null | undefined} target
 * @param {string} selector
 * @returns {HTMLElement | null | undefined}
 */
function findClosest(target, selector) {
  return /** @type {Element | null | undefined} */ (target)?.closest(selector);
}

function saveState() {
  vscode.setState({ selectedKey, collapsedKeys: [...collapsedKeys], expandedKeys: [...expandedKeys] });
}

function updateVisibility() {
  targetBranch.hidden = mode.value !== 'branch';
  branchBase.hidden = mode.value !== 'branch';
}

/** @param {ViewControls} controls */
function showTarget({ targetBranch: branch, targetBranchName, activeBranch: active, base }) {
  currentBranches.review = branch;
  currentBranches.base = base?.ref;
  const isActive = branch !== undefined && branch === active;
  const [label, activeLabel] = /** @type {HTMLCollectionOf<HTMLElement>} */ (targetBranch.children);
  label.textContent = targetBranchName ?? 'Choose a branch';
  activeLabel.hidden = !isActive;
  targetBranch.title = [targetBranchName, isActive && 'Active branch'].filter(Boolean).join('\n');
  targetBranch.setAttribute('aria-label', 'Branch to review: ' + (targetBranchName ?? 'none') + (isActive ? ', active branch' : ''));
  if (active !== activeBranch) {
    activeBranch = active;
    if (!branchPicker.hidden) drawBranchRows();
  }
}

/**
 * The old and new path of each row with a renamed file.
 * @type {WeakMap<Element, { readonly before: RenamedPath, readonly after: RenamedPath }>}
 */
const renames = new WeakMap();

/** @param {RenamedPath} path */
function getPath({ start, changed, end }) {
  return start + changed + end;
}

/**
 * @param {string} label
 * @param {RenamedPath} path
 */
function createTooltipLine(label, path) {
  const line = document.createElement('div');
  const heading = document.createElement('span');
  heading.className = 'tooltip-label';
  heading.textContent = label;
  const value = document.createElement('span');
  const changed = document.createElement('strong');
  changed.textContent = path.changed;
  value.append(path.start, changed, path.end);
  line.append(heading, value);
  return line;
}

/**
 * Shows the old and new path under each other, below the row and as close to the given
 * horizontal position as fits. A normal title cannot have bold text.
 * @param {Element} row
 */
function showTooltip(row, x = 0) {
  const rename = renames.get(row);
  if (!rename) return;
  const { before, after } = rename;
  tooltip.replaceChildren(createTooltipLine('Old', before), createTooltipLine('New', after));
  tooltip.hidden = false;
  const { top, bottom } = row.getBoundingClientRect();
  const { width, height } = tooltip.getBoundingClientRect();
  const maximumLeft = window.innerWidth - width - tooltipMargin;
  tooltip.style.left = Math.max(tooltipMargin, Math.min(x, maximumLeft)) + 'px';
  tooltip.style.top = (bottom + height > window.innerHeight ? Math.max(0, top - height) : bottom) + 'px';
}

function hideTooltip() {
  clearTimeout(tooltipTimer);
  tooltip.hidden = true;
}

/**
 * Redraws the tree without losing the keyboard focus.
 * @param {readonly SerializedTreeNode[]} nodes
 * @param {readonly ThreadRow[]} otherThreads
 */
function showNodes(nodes, otherThreads) {
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focused = active && tree.contains(active) ? active : undefined;
  const checkId = focused?.dataset.checkId;
  const action = focused?.dataset.action;
  let treeKey = findClosest(focused, '[data-tree-key]')?.dataset.treeKey;
  const previousKeys = getTreeRows().map((row) => row.dataset.treeKey);
  hideTooltip();
  tree.replaceChildren();
  renderNodes(nodes, tree);
  if (otherThreads.length > 0) tree.append(createOtherThreads(otherThreads));
  // From a deleted comment, go on from the row above it.
  const keys = new Set(getTreeRows().map((row) => row.dataset.treeKey));
  /** @type {(key: string | undefined) => string | undefined} */
  const findRemaining = (key) => key === undefined || keys.has(key) || !key.startsWith(threadKeyPrefix)
    ? key
    : previousKeys.slice(0, Math.max(0, previousKeys.indexOf(key))).reverse().find((previous) => keys.has(previous)) ?? key;
  const remainingKey = findRemaining(selectedKey);
  if (remainingKey !== selectedKey) selectRow(getTreeRows().find((row) => row.dataset.treeKey === remainingKey));
  treeKey = findRemaining(treeKey);
  if (!focused) return;
  /** @type {(selector: string, name: string, value: string | undefined) => HTMLElement | undefined} */
  const find = (selector, name, value) =>
    [.../** @type {NodeListOf<HTMLElement>} */ (tree.querySelectorAll(selector))]
      .find((element) => element.dataset[name] === value);
  const target = checkId !== undefined
    ? find('[data-check-id]', 'checkId', checkId)
    : find('[data-tree-key]', 'treeKey', treeKey);
  const button = /** @type {HTMLElement | null | undefined} */ (
    (action && target?.querySelector('[data-action="' + action + '"]')) || target?.querySelector('.file, .thread')
  );
  (button ?? target)?.focus({ preventScroll: true });
}

/** Returns the rows that can be selected, from top to bottom. Also those in closed folders. */
function getTreeRows() {
  return [.../** @type {NodeListOf<HTMLElement>} */ (tree.querySelectorAll('[data-tree-key]'))];
}

/** @param {HTMLElement} [row] The row to select, or nothing to only clear the selection. */
function selectRow(row) {
  tree.querySelectorAll('.selected').forEach((selected) => {
    selected.classList.remove('selected');
    selected.removeAttribute('aria-selected');
  });
  selectedKey = row?.dataset.treeKey;
  row?.classList.add('selected');
  row?.setAttribute('aria-selected', 'true');
  saveState();
}

/**
 * Sets the distance of a row to the column with checkboxes.
 * @param {HTMLElement} element
 * @param {number} depth
 */
function setRowIndent(element, depth) {
  element.style.setProperty('--row-indent', (16 + depth * 8) + 'px');
}

/**
 * @param {readonly SerializedTreeNode[]} nodes
 * @param {HTMLElement} parent
 */
function renderNodes(nodes, parent, depth = 0) {
  const list = document.createElement('ul');
  for (const node of nodes) {
    const item = document.createElement('li');
    if (node.kind === 'group') item.className = 'group-card';
    if (node.kind === 'group' && node.fileCount === 0) {
      item.append(createEmptyGroup(node, depth));
    } else if (node.kind !== 'file') {
      // The root with all changes always stays open.
      const isRoot = node.kind === 'directory' && node.path === '';
      const startsClosed = node.kind === 'group' && node.collapsed;
      const directoryRow = document.createElement('div');
      directoryRow.className = 'directory-row';
      directoryRow.append(createReviewCheckbox(node, depth));
      const details = document.createElement('details');
      details.className = 'directory-details';
      details.open = isRoot || (startsClosed ? expandedKeys.has(node.id) : !collapsedKeys.has(node.id));
      details.addEventListener('toggle', () => {
        const [changed, isChanged] = startsClosed
          ? [expandedKeys, details.open]
          : [collapsedKeys, !details.open];
        if (isChanged) changed.add(node.id);
        else changed.delete(node.id);
        saveState();
      });
      const summary = document.createElement('summary');
      summary.dataset.treeKey = node.id;
      setRowIndent(summary, depth);
      summary.setAttribute('aria-selected', String(node.id === selectedKey));
      if (node.id === selectedKey) summary.classList.add('selected');
      const chevron = document.createElement('span');
      chevron.className = 'chevron';
      // An empty title hides the one of the row, which is about opening the diff.
      chevron.title = '';
      const chevronIcon = document.createElement('span');
      chevronIcon.className = 'codicon codicon-chevron-down';
      chevronIcon.setAttribute('aria-hidden', 'true');
      chevron.append(chevronIcon);
      const label = document.createElement('span');
      label.className = 'directory-label';
      label.textContent = node.label;
      summary.dataset.id = node.id;
      summary.title = isRoot
        ? 'Open all changes'
        : 'Open ' + (node.kind === 'group' ? 'group' : 'folder') + ' changes';
      if (!isRoot) summary.append(chevron);
      if (node.kind === 'group') {
        summary.classList.add('group');
        summary.append(...createGroupLabel(node, label));
      } else {
        summary.append(label);
      }
      details.append(summary);
      renderNodes(node.children, details, depth + 1);
      directoryRow.append(details);
      item.append(directoryRow);
    } else {
      const row = document.createElement('div');
      row.className = 'file-row';
      row.dataset.id = node.id;
      row.dataset.treeKey = node.id;
      row.dataset.unsupported = String(Boolean(node.warning));
      row.dataset.status = node.status;
      setRowIndent(row, depth);
      row.setAttribute('aria-selected', String(node.id === selectedKey));
      if (node.id === selectedKey) row.classList.add('selected');
      row.append(createReviewCheckbox(node, depth));
      const button = document.createElement('button');
      button.className = 'file';
      button.type = 'button';
      if (node.rename) {
        renames.set(row, node.rename);
        button.setAttribute('aria-label', node.path + ', ' + node.rename.action + ' from ' + getPath(node.rename.before));
      } else {
        button.title = node.path;
      }
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = node.label;
      button.append(name);
      if (node.rename) {
        const oldName = document.createElement('span');
        oldName.className = 'old-name';
        oldName.textContent = 'old: ' + node.rename.oldName;
        button.append(oldName);
      }
      if (node.warning) {
        const warning = document.createElement('span');
        warning.className = 'unsupported-warning';
        warning.textContent = '⚠';
        warning.title = node.warning;
        warning.setAttribute('aria-label', warning.title);
        button.append(warning);
      }
      const detail = document.createElement('span');
      detail.className = 'detail';
      if (node.showStagingState) {
        const stagingState = document.createElement('span');
        stagingState.className = 'staging-badge';
        stagingState.textContent = node.stagingState === 'staged' ? 'staged' : 'unstaged';
        detail.append(createOptional(stagingState));
      }
      const statuses = [createStatusBadge(
        node.status,
        node.rename?.action ?? node.status,
        node.rename?.onlyEditsUnstaged ? 'staged' : node.stagingState,
      )];
      if (node.rename?.edited) statuses.push(createStatusBadge('modified', 'modified', node.stagingState));
      const counts = document.createElement('span');
      counts.className = 'line-counts';
      if (node.addedLines !== undefined && node.addedLines > 0) {
        const added = document.createElement('span');
        added.className = 'line-count added';
        added.textContent = '↑ ' + node.addedLines;
        added.title = node.addedLines + ' added';
        added.setAttribute('aria-label', node.addedLines + ' lines added');
        counts.append(added);
      }
      if (node.removedLines !== undefined && node.removedLines > 0) {
        const removed = document.createElement('span');
        removed.className = 'line-count removed';
        removed.textContent = '↓ ' + node.removedLines;
        removed.title = node.removedLines + ' removed';
        removed.setAttribute('aria-label', node.removedLines + ' lines removed');
        counts.append(removed);
      }
      detail.append(createOptional(counts), ...statuses);
      row.append(button);
      if (node.canOpenFile) {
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
      if (node.threads.length > 0) item.append(createThreadRows(node.threads, depth + 1, false));
    }
    list.append(item);
  }
  parent.append(list);
}

/**
 * @param {Extract<SerializedTreeNode, { kind: 'group' }>} group
 * @param {HTMLElement} label
 */
function createGroupLabel(group, label) {
  const icon = document.createElement('span');
  icon.className = 'codicon codicon-layers';
  icon.setAttribute('aria-hidden', 'true');
  const count = document.createElement('span');
  count.className = 'group-count';
  count.textContent = String(group.fileCount);
  count.title = group.fileCount + (group.fileCount === 1 ? ' file' : ' files');
  count.setAttribute('aria-label', count.title);
  return [icon, label, count];
}

/**
 * A group without files has nothing to open, tick or fold.
 * @param {Extract<SerializedTreeNode, { kind: 'group' }>} group
 * @param {number} depth
 */
function createEmptyGroup(group, depth) {
  const row = document.createElement('div');
  row.className = 'group empty';
  setRowIndent(row, depth);
  const label = document.createElement('span');
  label.className = 'directory-label';
  label.textContent = group.label;
  row.append(...createGroupLabel(group, label));
  return row;
}

/** @type {Partial<Record<FileChangeStatus, string>>} */
const statusLetters = { deleted: 'D', modified: 'M', renamed: 'R', copied: 'C', 'type-changed': 'T' };

/**
 * @param {FileChangeStatus} status
 * @param {string} description
 * @param {StagingState | undefined} stagingState
 */
function createStatusBadge(status, description, stagingState) {
  const badge = document.createElement('span');
  badge.className = 'status';
  badge.dataset.status = status;
  if (stagingState) badge.dataset.stagingState = stagingState;
  badge.textContent = status === 'added'
    ? (stagingState === 'untracked' ? 'U' : 'A')
    : (statusLetters[status] ?? status.slice(0, 1).toUpperCase());
  badge.title = description.charAt(0).toUpperCase() + description.slice(1)
    + (stagingState ? ' · ' + stagingState : '');
  badge.setAttribute('aria-label', badge.title);
  return badge;
}

/** Keeps the keys of comments apart from those of files and folders. */
const threadKeyPrefix = 'thread:';

/**
 * @param {readonly ThreadRow[]} threads
 * @param {number} depth
 * @param {boolean} showFile Whether to name the file, because the rows are not below it.
 */
function createThreadRows(threads, depth, showFile) {
  const list = document.createElement('ul');
  for (const thread of threads) {
    const item = document.createElement('li');
    item.append(createThreadRow(thread, depth, showFile));
    list.append(item);
  }
  return list;
}

/**
 * @param {ThreadRow} thread
 * @param {number} depth
 * @param {boolean} showFile
 */
function createThreadRow({ id, title, path, line, resolved, outdated, lastAuthor }, depth, showFile) {
  const row = document.createElement('div');
  row.className = 'thread-row';
  row.dataset.threadId = id;
  row.dataset.treeKey = threadKeyPrefix + id;
  row.dataset.resolved = String(resolved);
  setRowIndent(row, depth);
  const isSelected = row.dataset.treeKey === selectedKey;
  row.setAttribute('aria-selected', String(isSelected));
  row.classList.toggle('selected', isSelected);

  const button = document.createElement('button');
  button.className = 'thread';
  button.type = 'button';
  const states = [resolved && 'Resolved', 'Last comment: ' + lastAuthor, outdated && 'Outdated'].filter(Boolean);
  button.title = [title, path + ':' + line, states.join(', ')].filter(Boolean).join('\n');
  button.setAttribute('aria-label', ['Comment: ' + title, showFile && path, 'line ' + line, ...states].filter(Boolean).join(', '));
  const icon = document.createElement('span');
  icon.className = resolved ? 'codicon codicon-check' : 'author-icon';
  icon.dataset.author = lastAuthor;
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'thread-title';
  label.textContent = title;
  button.append(icon, label);
  // Below its file, a number alone could be taken for a count. The tooltip has the line.
  if (showFile) {
    const place = document.createElement('span');
    place.className = 'thread-place';
    const fileName = document.createElement('span');
    fileName.className = 'thread-file';
    fileName.textContent = path.slice(path.lastIndexOf('/') + 1);
    place.append(fileName, ':' + line);
    button.append(place);
  }

  const actions = document.createElement('span');
  actions.className = 'thread-actions';
  actions.append(
    createThreadAction('copy', 'Copy Path for Your Agent', 'link'),
    createThreadAction('resolve', resolved ? 'Reopen' : 'Resolve', resolved ? 'issue-reopened' : 'check'),
    createThreadAction('delete', 'Delete', 'trash'),
  );
  row.append(button, actions);
  return row;
}

/**
 * @param {string} action
 * @param {string} title
 * @param {string} iconName
 */
function createThreadAction(action, title, iconName) {
  const button = document.createElement('button');
  button.className = 'icon-button';
  button.type = 'button';
  button.dataset.action = action;
  button.title = title;
  button.setAttribute('aria-label', title);
  const icon = document.createElement('span');
  icon.className = 'codicon codicon-' + iconName;
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon);
  return button;
}

/** @param {readonly ThreadRow[]} threads */
function createOtherThreads(threads) {
  const section = document.createElement('section');
  section.id = 'other-threads';
  const heading = document.createElement('div');
  heading.className = 'other-threads-heading';
  heading.textContent = 'Comments on other files';
  section.append(heading, createThreadRows(threads, 0, true));
  return section;
}

/**
 * Opens the next comment that is not resolved, in the order of the tree. After the last one comes the first.
 * @param {1 | -1} step
 */
function goToThread(step) {
  const rows = getTreeRows();
  if (step < 0) rows.reverse();
  const position = rows.findIndex((row) => row.dataset.treeKey === selectedKey);
  const next = [...rows.slice(position + 1), ...rows.slice(0, position + 1)]
    .find((row) => row.dataset.resolved === 'false');
  if (!next) return;
  for (let folder = next.closest('details'); folder; folder = folder.parentElement?.closest('details') ?? null) {
    folder.open = true;
  }
  selectRow(next);
  next.scrollIntoView({ block: 'nearest' });
  vscode.postMessage({ type: 'openThread', id: next.dataset.threadId ?? '', pinned: false });
}

/**
 * Wraps a detail of a file that disappears as a whole when its row is too narrow. The styles
 * decide which one disappears first.
 * @param {HTMLElement} detail
 */
function createOptional(detail) {
  const wrapper = document.createElement('span');
  wrapper.className = 'optional';
  wrapper.append(detail);
  return wrapper;
}

/**
 * @param {SerializedTreeNode} node
 * @param {number} depth
 */
function createReviewCheckbox(node, depth) {
  const wrapper = document.createElement('label');
  wrapper.className = 'review-checkbox';
  setRowIndent(wrapper, depth);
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
  vscode.postMessage({ type: 'mode', mode: /** @type {ComparisonMode} */ (mode.value) });
});
tree.addEventListener('click', (event) => {
  const checkbox = /** @type {HTMLInputElement | null} */ (
    findClosest(event.target, '.review-checkbox input[data-check-id]')
  );
  if (checkbox) {
    event.stopPropagation();
    vscode.postMessage({
      type: 'check',
      id: checkbox.dataset.checkId ?? '',
      checked: checkbox.checked
    });
    return;
  }

  const threadRow = findClosest(event.target, '.thread-row');
  if (threadRow) {
    selectRow(threadRow);
    const id = threadRow.dataset.threadId ?? '';
    const action = findClosest(event.target, '[data-action]')?.dataset.action;
    if (action === undefined) {
      vscode.postMessage({ type: 'openThread', id, pinned: event.detail > 1 });
    } else if (event.detail > 1) {
      // The second click of a double click can be on another comment, or on the opposite button.
    } else if (action === 'copy') {
      vscode.postMessage({ type: 'copyThreadPath', id });
    } else if (action === 'resolve') {
      vscode.postMessage({ type: 'resolveThread', id, resolved: threadRow.dataset.resolved !== 'true' });
    } else {
      vscode.postMessage({ type: 'deleteThread', id });
    }
    return;
  }

  const fileRow = findClosest(event.target, '.file-row[data-id]');
  const openFile = findClosest(event.target, 'button[data-open-file]');
  if (fileRow) selectRow(fileRow);
  const summary = findClosest(event.target, 'summary[data-tree-key]');
  if (summary) {
    // Only the chevron expands or collapses a folder, or the keyboard, which has no click count.
    const toggles = summary.querySelector('.chevron')
      && (event.detail === 0 || findClosest(event.target, '.chevron'));
    if (!toggles) {
      // A group opens like a folder, but cannot be selected.
      selectRow(summary.classList.contains('group') ? undefined : summary);
      event.preventDefault();
      const { id } = summary.dataset;
      if (id !== undefined) vscode.postMessage({ type: 'openDirectory', id });
    }
  }
  if (openFile && fileRow) {
    event.stopPropagation();
    vscode.postMessage({ type: 'openFile', id: fileRow.dataset.id ?? '' });
  } else if (fileRow && fileRow.dataset.unsupported !== 'true') {
    vscode.postMessage({ type: 'open', id: fileRow.dataset.id ?? '', pinned: event.detail > 1 });
  }
});

/**
 * Skips parts with a title, because their own tooltip would overlap the one of the row.
 * @param {EventTarget | null} target
 */
function getTooltipRow(target) {
  return findClosest(target, '[title]') ? null : findClosest(target, '.file-row');
}

tree.addEventListener('mouseover', (event) => {
  const row = getTooltipRow(event.target);
  if (row && row === getTooltipRow(event.relatedTarget)) return;
  hideTooltip();
  if (row && renames.has(row)) tooltipTimer = setTimeout(() => showTooltip(row, mouseX), tooltipDelay);
});
tree.addEventListener('mousemove', (event) => {
  mouseX = event.clientX;
});
tree.addEventListener('mouseleave', hideTooltip);
tree.addEventListener('focusin', (event) => {
  hideTooltip();
  const target = /** @type {Element} */ (event.target);
  const row = target.closest('.file-row');
  if (row && renames.has(row) && target.matches(':focus-visible')) showTooltip(row);
});
tree.addEventListener('focusout', hideTooltip);
window.addEventListener('scroll', hideTooltip);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') hideTooltip();
});

/** More rows than this in one section are slow to draw, and nobody reads them. */
const maximumSectionRows = 300;

/**
 * A row in the list of branches. The value of a branch is what is sent when it is chosen, or
 * undefined for the row that lets the extension determine the base.
 * @typedef {{ readonly kind: 'heading', readonly key: string, readonly label: string }} HeadingRow
 * @typedef {{
 *   readonly kind: 'folder', readonly key: string, readonly label: string, readonly level: number,
 *   readonly isOpen: boolean, readonly isActive: boolean,
 * }} FolderRow
 * @typedef {{
 *   readonly kind: 'branch', readonly key: string, readonly label: string, readonly level: number,
 *   readonly value?: string, readonly name: string, readonly details: string, readonly isCurrent: boolean,
 *   readonly isActive: boolean, readonly remoteStatus?: RemoteStatus,
 * }} BranchRow
 * @typedef {HeadingRow | FolderRow | BranchRow} PickerRow
 */

/** @type {BranchPurpose} */
let branchPurpose = 'review';
/** @type {BranchList | undefined} */
let receivedBranches;
/**
 * What is chosen now: the reviewed branch, and the full name of what it is compared with.
 * @type {Record<BranchPurpose, string | undefined>}
 */
const currentBranches = { review: undefined, base: undefined };
/**
 * The name of the local branch that is checked out.
 * @type {string | undefined}
 */
let activeBranch;
/** @type {readonly PickerRow[]} */
let pickerRows = [];
/**
 * The key of the row that Enter uses.
 * @type {string | undefined}
 */
let activeRow;
/**
 * The folders that the user opened or closed, by their key.
 * @type {Map<string, boolean>}
 */
const folderStates = new Map();
/** Signing in can take the focus, which must not close the list. */
let isSigningIn = false;
/** When the list closed because it lost the focus. */
let pickerFocusLostAt = -Infinity;

/** @param {BranchPurpose} purpose */
function openBranchPicker(purpose) {
  // A click on the button first takes the focus, which already closes the list.
  if (purpose === branchPurpose && performance.now() - pickerFocusLostAt < 500) return;
  branchPurpose = purpose;
  // Otherwise the last list is shown until the new one arrives.
  if (receivedBranches?.purpose !== purpose) receivedBranches = undefined;
  const label = purpose === 'review' ? 'Choose a branch to review' : 'Choose a branch to compare with';
  branchPicker.setAttribute('aria-label', label);
  branchPicker.hidden = false;
  targetBranch.setAttribute('aria-expanded', String(purpose === 'review'));
  branchSearch.value = '';
  activeRow = undefined;
  drawBranchRows();
  branchSearch.focus();
  vscode.postMessage({ type: 'listBranches', purpose, signIn: false });
}

function closeBranchPicker() {
  branchPicker.hidden = true;
  targetBranch.setAttribute('aria-expanded', 'false');
  isSigningIn = false;
}

/** Closes the list with the keyboard, and returns to what opened it. */
function leaveBranchPicker() {
  closeBranchPicker();
  (branchPurpose === 'review' ? targetBranch : changeBase).focus();
}

/**
 * Chooses a branch, or opens or closes a folder.
 * @param {PickerRow | undefined} row
 */
function useBranchRow(row) {
  if (row?.kind === 'folder') {
    // While searching, all folders with a result are open.
    if (!branchSearch.value.trim()) toggleBranchFolder(row);
  } else if (row?.kind === 'branch') {
    leaveBranchPicker();
    vscode.postMessage(branchPurpose === 'review'
      ? { type: 'target', targetBranch: row.value }
      : { type: 'chooseBase', ref: row.value });
  }
}

/** @param {FolderRow} row */
function toggleBranchFolder(row) {
  folderStates.set(row.key, !row.isOpen);
  activeRow = row.key;
  drawBranchRows();
}

/**
 * Lists the local branches and then the remote ones, in their folders. Only has the branches
 * with all the words that the user typed.
 */
function getPickerRows() {
  const words = branchSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
  /** @param {string} name */
  const matches = (name) => words.every((word) => name.toLowerCase().includes(word));
  /** @type {PickerRow[]} */
  const rows = [];
  let isCut = false;
  if (!receivedBranches) return { rows, isCut };
  if (branchPurpose === 'base' && matches('Automatic')) {
    rows.push({ kind: 'branch', key: 'automatic', label: 'Automatic', level: 1, name: 'Automatic', details: 'Closest main branch', isCurrent: false, isActive: false });
  }
  for (const isRemote of [false, true]) {
    const branches = receivedBranches.branches
      .filter((branch) => branch.isRemote === isRemote && matches(branch.name))
      .map(({ ref, name, lastAuthor, lastCommitAge, remoteStatus }) => {
        // A local branch to review is known by its short name.
        const value = branchPurpose === 'review' && !isRemote ? name : ref;
        const isCurrent = value === currentBranches[branchPurpose];
        return { ref, name, value, isCurrent, isActive: !isRemote && name === activeBranch, remoteStatus, details: [lastAuthor, lastCommitAge].filter(Boolean).join(', ') };
      });
    if (!branches.length) continue;
    const label = isRemote ? 'Remote' : 'Local';
    const section = getFolderRows(branches, label + ':', '', isRemote, words.length > 0);
    isCut ||= section.length > maximumSectionRows;
    rows.push({ kind: 'heading', key: label, label }, ...section.slice(0, maximumSectionRows));
  }
  return { rows, isCut };
}

/**
 * Lists the folders and then the branches in a folder, in alphabetical order.
 * @param {readonly { ref: string, name: string, value: string, isCurrent: boolean, isActive: boolean, details: string, remoteStatus?: RemoteStatus }[]} branches
 * @param {string} section
 * @param {string} path The names of the folders around these branches, which each end with a slash.
 * @param {boolean} isRemote
 * @param {boolean} isSearching
 * @returns {PickerRow[]}
 */
function getFolderRows(branches, section, path, isRemote, isSearching) {
  const level = path.split('/').length;
  /** @type {Map<string, (typeof branches)[number][]>} */
  const folders = new Map();
  /** @type {BranchRow[]} */
  const files = [];
  for (const branch of branches) {
    const [label, ...rest] = branch.name.slice(path.length).split('/');
    if (rest.length) {
      folders.set(label, [...folders.get(label) ?? [], branch]);
    } else {
      const { ref, name, value, isCurrent, isActive, details, remoteStatus } = branch;
      files.push({ kind: 'branch', key: ref, label, level, name, value, isCurrent, isActive, details, remoteStatus });
    }
  }
  /** @type {(left: string, right: string) => number} */
  const compare = (left, right) => left.localeCompare(right);
  return [
    ...[...folders].sort(([left], [right]) => compare(left, right)).flatMap(([label, children]) => {
      const folder = path + label + '/';
      const key = section + folder;
      // There can be many remote branches, so their innermost folders start closed. The first
      // folder is the remote itself, which always starts open.
      const hasFolders = children.some(({ name }) => name.slice(folder.length).includes('/'));
      const isOpenAtFirst = !isRemote || !path || hasFolders || children.some(({ isCurrent }) => isCurrent);
      const isOpen = isSearching || (folderStates.get(key) ?? isOpenAtFirst);
      // A closed folder hides the active branch, so it gets the mark instead.
      const isActive = !isOpen && children.some((child) => child.isActive);
      return [
        /** @type {FolderRow} */ ({ kind: 'folder', key, label, level, isOpen, isActive }),
        ...isOpen ? getFolderRows(children, section, folder, isRemote, isSearching) : [],
      ];
    }),
    ...files.sort((left, right) => compare(left.label, right.label)),
  ];
}

function drawBranchRows() {
  const { rows, isCut } = getPickerRows();
  pickerRows = rows;
  const { scrollTop } = branchList;
  branchList.replaceChildren(...rows.map(createBranchRow));
  branchList.scrollTop = scrollTop;
  if (!rows.some(({ key }) => key === activeRow)) {
    const branches = rows.filter((row) => row.kind === 'branch');
    const first = branches.find(({ isCurrent }) => isCurrent)
      ?? (branchSearch.value.trim() ? branches[0] : rows.find(({ kind }) => kind !== 'heading'));
    setActiveRow(first?.key);
  } else {
    setActiveRow(activeRow, false);
  }

  const { fetching = true, error } = receivedBranches ?? {};
  const messages = [
    !rows.length && !fetching && (receivedBranches?.branches.length ? 'No matching branches.' : 'No branches.'),
    isCut && 'Some branches are not shown. Search to find them.',
    fetching && 'Fetching…',
    error !== undefined && '⚠ Could not fetch.',
  ].filter(Boolean);
  branchStatus.hidden = !messages.length;
  branchStatus.title = error ?? '';
  /** @type {HTMLElement} */ (branchStatus.firstElementChild).textContent = messages.join(' ');
  fetchAgain.hidden = error === undefined;
}

/**
 * @param {PickerRow} row
 * @param {number} index
 */
function createBranchRow(row, index) {
  const element = document.createElement('div');
  element.id = 'branch-row-' + index;
  const label = document.createElement('span');
  label.className = 'branch-label';
  label.textContent = row.label;
  if (row.kind === 'heading') {
    element.className = 'branch-heading';
    element.append(label);
    return element;
  }
  element.className = 'branch-row';
  element.dataset.index = String(index);
  element.style.setProperty('--level', String(row.level));
  element.setAttribute('role', 'treeitem');
  element.setAttribute('aria-level', String(row.level));
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  element.append(icon, label);
  if (row.isActive) {
    const activeLabel = document.createElement('span');
    activeLabel.className = 'active-branch';
    activeLabel.textContent = 'active';
    element.append(activeLabel);
  }
  if (row.kind === 'folder') {
    icon.className = 'codicon codicon-chevron-' + (row.isOpen ? 'down' : 'right');
    element.setAttribute('aria-expanded', String(row.isOpen));
  } else {
    icon.className = 'codicon codicon-' + (row.isCurrent ? 'check' : 'blank');
    if (row.isCurrent) element.setAttribute('aria-current', 'true');
    element.classList.toggle('active', row.isActive);
    const description = [row.name, row.isActive && 'Active branch', row.details, row.remoteStatus && describeRemoteStatus(row.remoteStatus)].filter(Boolean);
    element.title = description.join('\n');
    element.setAttribute('aria-label', description.join(', '));
    const details = document.createElement('span');
    details.className = 'branch-details';
    details.textContent = row.details;
    element.append(details);
    if (row.remoteStatus) element.append(...createRemoteStatus(row.remoteStatus));
  }
  return element;
}

/**
 * Shows how a branch differs from its remote. A branch without a difference gets nothing, so that
 * the others stand out.
 * @param {RemoteStatus} remoteStatus
 */
function createRemoteStatus(remoteStatus) {
  /** @type {(text: string, className: string) => HTMLElement} */
  const create = (text, className) => {
    const element = document.createElement('span');
    element.className = className;
    element.textContent = text;
    return element;
  };
  if (remoteStatus.kind === 'none') return [create('no remote', 'remote-status no-remote')];
  if (remoteStatus.kind === 'unlinked') return [create('no upstream', 'remote-status')];
  if (remoteStatus.kind === 'gone') return [create('gone', 'remote-status')];
  const { ahead, behind, upstream, hasSameName } = remoteStatus;
  const counts = [ahead && '↑' + ahead, behind && '↓' + behind].filter(Boolean).join(' ');
  return [
    ...counts ? [create(counts, 'remote-status')] : [],
    // Otherwise it looks as if the branch itself is on the remote.
    ...hasSameName ? [] : [create(upstream, 'upstream')],
  ];
}

/** @param {RemoteStatus} remoteStatus */
function describeRemoteStatus(remoteStatus) {
  if (remoteStatus.kind === 'none') return 'No remote branch';
  if (remoteStatus.kind === 'unlinked') return 'Not linked to the remote branch with this name';
  if (remoteStatus.kind === 'gone') return remoteStatus.upstream + ' was deleted';
  const { ahead, behind, upstream } = remoteStatus;
  /** @param {number} count */
  const commits = (count) => count + (count === 1 ? ' commit' : ' commits');
  if (ahead && behind) return commits(ahead) + ' ahead of and ' + commits(behind) + ' behind ' + upstream;
  if (ahead) return commits(ahead) + ' ahead of ' + upstream;
  if (behind) return commits(behind) + ' behind ' + upstream;
  return 'Same as ' + upstream;
}

/** @param {string | undefined} key */
function setActiveRow(key, scrolls = true) {
  activeRow = key;
  branchSearch.removeAttribute('aria-activedescendant');
  pickerRows.forEach((row, index) => {
    if (row.kind === 'heading') return;
    const element = branchList.children[index];
    const isActive = row.key === key;
    element.setAttribute('aria-selected', String(isActive));
    if (!isActive) return;
    branchSearch.setAttribute('aria-activedescendant', element.id);
    if (scrolls) element.scrollIntoView({ block: 'nearest' });
  });
}

targetBranch.addEventListener('click', () => openBranchPicker('review'));
targetBranch.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown') return;
  event.preventDefault();
  openBranchPicker('review');
});
changeBase.addEventListener('click', () => openBranchPicker('base'));
branchSearch.addEventListener('input', () => {
  activeRow = undefined;
  branchList.scrollTop = 0;
  drawBranchRows();
});
branchList.addEventListener('click', (event) => {
  const index = findClosest(event.target, '.branch-row')?.dataset.index;
  if (index !== undefined) useBranchRow(pickerRows[Number(index)]);
});
fetchAgain.addEventListener('click', () => {
  isSigningIn = true;
  // The button disappears while fetching.
  branchSearch.focus();
  vscode.postMessage({ type: 'listBranches', purpose: branchPurpose, signIn: true });
});
branchPicker.addEventListener('focusout', (event) => {
  const next = /** @type {Node | null} */ (event.relatedTarget);
  if (branchPicker.hidden || branchPicker.contains(next) || (!next && isSigningIn)) return;
  closeBranchPicker();
  pickerFocusLostAt = performance.now();
});
branchPicker.addEventListener('keydown', (event) => {
  const active = pickerRows.find(({ key }) => key === activeRow);
  const isSearching = Boolean(branchSearch.value.trim());
  if (event.key === 'Escape') {
    leaveBranchPicker();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    // While searching, a folder has nothing to do.
    const rows = pickerRows.filter(({ kind }) => kind === 'branch' || (kind === 'folder' && !isSearching));
    if (!rows.length) return;
    const step = event.key === 'ArrowDown' ? 1 : rows.length - 1;
    setActiveRow(rows[(rows.findIndex(({ key }) => key === activeRow) + step) % rows.length].key);
  } else if (!branchSearch.value && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    if (active?.kind === 'folder' && active.isOpen === (event.key === 'ArrowLeft')) {
      toggleBranchFolder(active);
    } else if (active && active.kind !== 'heading' && event.key === 'ArrowLeft') {
      const parent = pickerRows.slice(0, pickerRows.indexOf(active)).reverse()
        .find((row) => row.kind === 'folder' && row.level < active.level);
      if (parent && active.level > 1) setActiveRow(parent.key);
    }
  } else if (event.key === 'Enter' && event.target !== fetchAgain && !event.isComposing) {
    useBranchRow(active);
  } else {
    // After a click in the list, typing still searches.
    if (event.target === branchList && event.key.length === 1) branchSearch.focus();
    return;
  }
  event.preventDefault();
});

/** @param {ViewConfigList} list */
function showViewConfigs({ names, active }) {
  closeViewConfigs();
  const separator = document.createElement('div');
  separator.className = 'menu-separator';
  separator.setAttribute('role', 'separator');
  viewConfigMenu.replaceChildren(
    createMenuRow(createUseButton('Default view', undefined, active === undefined)),
    ...names.map((name) => {
      const edit = createMenuButton('edit', '', { type: 'openViewConfig', name });
      edit.title = 'Edit';
      edit.setAttribute('aria-label', 'Edit ' + name);
      return createMenuRow(createUseButton(name, name, name === active), edit);
    }),
    separator,
    createMenuRow(createMenuButton('add', 'New view config...', { type: 'createViewConfig' })),
  );
}

/** @param {HTMLElement[]} buttons */
function createMenuRow(...buttons) {
  const row = document.createElement('div');
  row.className = 'menu-row';
  row.setAttribute('role', 'none');
  row.append(...buttons);
  return row;
}

/**
 * @param {string} label
 * @param {string | undefined} name
 * @param {boolean} isActive
 */
function createUseButton(label, name, isActive) {
  const button = createMenuButton(isActive ? 'check' : 'blank', label, { type: 'useViewConfig', name });
  button.setAttribute('role', 'menuitemradio');
  button.setAttribute('aria-checked', String(isActive));
  return button;
}

/**
 * @param {string} iconName
 * @param {string} label
 * @param {WebviewMessage} message
 */
function createMenuButton(iconName, label, message) {
  const button = document.createElement('button');
  button.type = 'button';
  button.tabIndex = -1;
  button.setAttribute('role', 'menuitem');
  const icon = document.createElement('span');
  icon.className = 'codicon codicon-' + iconName;
  icon.setAttribute('aria-hidden', 'true');
  button.append(icon);
  if (label) {
    const text = document.createElement('span');
    text.className = 'menu-label';
    text.textContent = label;
    button.append(text);
  }
  button.addEventListener('click', () => {
    closeViewConfigs();
    vscode.postMessage(message);
  });
  return button;
}

function closeViewConfigs() {
  clearTimeout(focusLostTimer);
  viewConfigMenu.hidden = true;
}

/** When the menu lost the focus, which closes it. */
let focusLostAt = -Infinity;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let focusLostTimer;

function toggleViewConfigs() {
  // A click on the icon in the title bar first takes the focus, which already closes the menu.
  const isJustClosed = performance.now() - focusLostAt < 500;
  if (!viewConfigMenu.hidden || isJustClosed) {
    focusLostAt = -Infinity;
    closeViewConfigs();
    return;
  }
  viewConfigMenu.hidden = false;
  /** @type {HTMLElement | null} */ (viewConfigMenu.querySelector('[aria-checked="true"]'))?.focus();
}

// Also happens when the user clicks somewhere else, or in another part of VS Code.
viewConfigMenu.addEventListener('focusout', (event) => {
  const next = /** @type {Node | null} */ (event.relatedTarget);
  if (viewConfigMenu.hidden || viewConfigMenu.contains(next)) return;
  focusLostAt = performance.now();
  if (next) {
    closeViewConfigs();
    return;
  }
  // VS Code can take the focus and give it back while it opens the view, so wait for that.
  clearTimeout(focusLostTimer);
  focusLostTimer = setTimeout(closeViewConfigs, 200);
});
viewConfigMenu.addEventListener('focusin', () => {
  clearTimeout(focusLostTimer);
  focusLostAt = -Infinity;
});
viewConfigMenu.addEventListener('keydown', (event) => {
  const rows = [...viewConfigMenu.querySelectorAll('.menu-row')];
  const row = findClosest(event.target, '.menu-row');
  if (event.key === 'Escape') {
    closeViewConfigs();
  } else if (row && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    const step = event.key === 'ArrowDown' ? 1 : rows.length - 1;
    rows[(rows.indexOf(row) + step) % rows.length].querySelector('button')?.focus();
  } else if (row && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    const buttons = row.querySelectorAll('button');
    buttons[event.key === 'ArrowRight' ? buttons.length - 1 : 0].focus();
  } else {
    return;
  }
  event.preventDefault();
});

/** @param {string | undefined} name */
function showInvalidViewConfig(name) {
  invalidViewConfig.hidden = name === undefined;
  if (name === undefined) return;
  const [text, open] = invalidViewConfig.children;
  text.textContent = '⚠ Cannot use view config "' + name + '".';
  /** @type {HTMLElement} */ (open).onclick = () => vscode.postMessage({ type: 'openViewConfig', name });
}

/** @param {ViewStatus['workspaceNotice']} notice */
function showWorkspaceNotice(notice) {
  workspaceNotice.hidden = !notice;
  if (!notice) return;
  const text = /** @type {HTMLElement} */ (workspaceNotice.querySelector(':scope > div > span'));
  const show = /** @type {HTMLElement} */ (workspaceNotice.querySelector('button'));
  text.textContent = notice.text;
  show.hidden = !notice.offerLocalChanges;
}

workspaceNotice.querySelector('button')?.addEventListener('click', () => {
  vscode.postMessage({ type: 'mode', mode: 'local' });
});

/** @param {ViewComments} message */
function showComments({ review, copied, switched, unreadable, deleted }) {
  const focused = comments.contains(document.activeElement) ? document.activeElement : null;
  showCommentLine(reviewComments, review);
  for (const title of ['Previous Comment', 'Next Comment']) {
    /** @type {HTMLElement} */ (reviewComments.querySelector('[title="' + title + '"]')).hidden = !review?.hasUnresolved;
  }
  showCommentLine(copiedPath, copied, false);
  showCommentLine(switchedComments, switched, false);
  showCommentLine(deletedComments, deleted);
  unreadableComments.hidden = unreadable.length === 0;
  unreadableComments.replaceChildren('⚠ Could not read ', ...unreadable.flatMap(({ path, name, canOpen }, index) => {
    const file = document.createElement(canOpen ? 'button' : 'span');
    file.textContent = name;
    file.title = path;
    if (canOpen) {
      file.className = 'link';
      file.setAttribute('type', 'button');
      file.addEventListener('click', () => vscode.postMessage({ type: 'openUnreadableComment', path }));
    }
    return index > 0 ? [', ', file] : [file];
  }));
  // The button that was used can be gone. Then go to Undo, or else to the first line.
  if (focused && (!focused.isConnected || focused.closest('[hidden]'))) {
    const next = /** @type {HTMLElement | null} */ (
      comments.querySelector('#deleted-comments:not([hidden]) button') ?? comments.querySelector(':scope > :not([hidden]) button')
    );
    next?.focus();
  }
}

/**
 * @param {HTMLElement} element
 * @param {CommentLine | undefined} line
 * @param {boolean} canBeCutOff Whether the text is cut off in a narrow side bar. The tooltip then repeats it.
 */
function showCommentLine(element, line, canBeCutOff = true) {
  element.hidden = !line;
  const text = /** @type {HTMLElement} */ (element.querySelector('.comment-text'));
  text.textContent = line?.text ?? '';
  text.title = [canBeCutOff && line?.text, line?.details].filter(Boolean).join('\n');
}

/**
 * A second click of a double click does nothing. It could undo more than the user wants, or be on
 * another line that moved to the same place.
 * @param {HTMLElement} line
 * @param {readonly WebviewMessage[]} messages The message of each of the last buttons in the line.
 */
function handleCommentButtons(line, messages) {
  [...line.querySelectorAll('button')].slice(-messages.length).forEach((button, index) => button.addEventListener('click', (event) => {
    if (event.detail < 2) vscode.postMessage(messages[index]);
  }));
}

// Clicking these quickly goes on to the next one each time.
reviewComments.querySelector('[title="Previous Comment"]')?.addEventListener('click', () => goToThread(-1));
reviewComments.querySelector('[title="Next Comment"]')?.addEventListener('click', () => goToThread(1));
handleCommentButtons(reviewComments, [{ type: 'copyCommentsPath' }, { type: 'deleteAll' }]);
handleCommentButtons(copiedPath, [{ type: 'dismissCopied' }]);
handleCommentButtons(switchedComments, [{ type: 'dismissSwitch' }]);
handleCommentButtons(deletedComments, [{ type: 'undoDelete' }, { type: 'dismissDeleted' }]);

window.addEventListener('message', (event) => {
  /** @type {ViewMessage} */
  const message = event.data;
  if (message.type === 'controls') {
    mode.value = message.mode;
    updateVisibility();
    showTarget(message);
    baseName.textContent = message.base ? 'vs ' + message.base.name : '';
    baseName.title = baseName.textContent;
  } else if (message.type === 'branchList') {
    // The other list can still arrive after opening this one.
    if (message.purpose !== branchPurpose) return;
    receivedBranches = message;
    isSigningIn &&= message.fetching;
    drawBranchRows();
  } else if (message.type === 'toggleViewConfigMenu') {
    toggleViewConfigs();
  } else if (message.type === 'viewConfigs') {
    showViewConfigs(message);
  } else if (message.type === 'comments') {
    showComments(message);
  } else if (message.type === 'nodes') {
    showNodes(message.nodes, message.otherThreads);
  } else if (message.type === 'status') {
    status.textContent = message.message;
    warning.hidden = !message.warning;
    warning.textContent = message.warning ? '⚠ ' + message.warning.text : '';
    warning.title = message.warning ? message.warning.details : '';
    showInvalidViewConfig(message.invalidViewConfig);
    showWorkspaceNotice(message.workspaceNotice);
  }
});

vscode.postMessage({ type: 'ready' });
