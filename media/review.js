/**
 * @import { RenamedPath } from '../src/git/renames'
 * @import { ComparisonMode, FileChangeStatus, StagingState } from '../src/git/comparison'
 * @import {
 *   BranchList, BranchPurpose, SerializedChangeNode, SerializedTreeNode, ViewConfigList, ViewControls, ViewMessage,
 *   WebviewMessage,
 * } from '../src/vscode/webviewMessages'
 */

const vscode = acquireVsCodeApi();
const mode = /** @type {HTMLSelectElement} */ (document.getElementById('mode'));
const targetBranch = /** @type {HTMLSelectElement} */ (document.getElementById('target-branch'));
const branchBase = /** @type {HTMLElement} */ (document.getElementById('branch-base'));
const baseName = /** @type {HTMLElement} */ (document.getElementById('base-name'));
const changeBase = /** @type {HTMLElement} */ (document.getElementById('change-base'));
const commit = /** @type {HTMLSelectElement} */ (document.getElementById('commit'));
const branchPicker = /** @type {HTMLElement} */ (document.getElementById('branch-picker'));
const branchSearch = /** @type {HTMLInputElement} */ (document.getElementById('branch-search'));
const branchList = /** @type {HTMLElement} */ (document.getElementById('branch-list'));
const branchStatus = /** @type {HTMLElement} */ (document.getElementById('branch-status'));
const fetchAgain = /** @type {HTMLElement} */ (document.getElementById('fetch-again'));
const viewConfigMenu = /** @type {HTMLElement} */ (document.getElementById('view-config-menu'));
const warning = /** @type {HTMLElement} */ (document.getElementById('warning'));
const invalidViewConfig = /** @type {HTMLElement} */ (document.getElementById('invalid-view-config'));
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
  commit.hidden = mode.value !== 'commit';
}

/** The value of the last item in the list of branches. Branch names cannot contain a space. */
const otherRemoteBranch = 'remote branch';
let selectedBranch = '';

/** @param {ViewControls} controls */
function showBranches({ branches, targetBranch: selected, remoteBranchName }) {
  const items = branches.map((name) => ({ value: name, label: name }));
  if (selected && remoteBranchName) items.push({ value: selected, label: remoteBranchName });
  // Without this, the last item would be selected already, and could not be chosen.
  if (!items.length) items.push({ value: '', label: 'Choose a branch' });
  setOptions(targetBranch, items, selected, (item) => item.value, (item) => item.label);
  selectedBranch = targetBranch.value;
  targetBranch.title = targetBranch.selectedOptions[0].label;
  targetBranch.append(new Option('Remote branch…', otherRemoteBranch));
}

/** The value of the last item in the list of commits, which lists more of them. */
const moreCommits = 'more';
let selectedCommit = '';

/** @param {ViewControls} controls */
function showCommits({ commits, hasMoreCommits, currentBranch, selectedCommit: selected }) {
  setOptions(commit, commits, selected, (value) => value.revision, (value) => value.subject + ' — ' + value.revision.slice(0, 8));
  selectedCommit = commit.value;
  if (hasMoreCommits) commit.append(new Option('More…', moreCommits));
  commit.setAttribute('aria-label', currentBranch ? 'Commit on ' + currentBranch : 'Commit');
}

/**
 * @template T
 * @param {HTMLSelectElement} select
 * @param {readonly T[]} items
 * @param {string | undefined} selected
 * @param {(item: T) => string} getValue
 * @param {(item: T) => string} getLabel
 */
function setOptions(select, items, selected, getValue, getLabel) {
  const previous = select.value;
  select.replaceChildren();
  for (const item of items) {
    const option = document.createElement('option');
    option.value = getValue(item);
    option.textContent = getLabel(item);
    select.append(option);
  }
  select.value = selected !== undefined && items.some((item) => getValue(item) === selected) ? selected : previous;
  if (!select.value && items.length) select.selectedIndex = 0;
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
 */
function showNodes(nodes) {
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focused = active && tree.contains(active) ? active : undefined;
  const checkId = focused?.dataset.checkId;
  const treeKey = findClosest(focused, '[data-tree-key]')?.dataset.treeKey;
  hideTooltip();
  tree.replaceChildren();
  renderNodes(nodes, tree);
  if (!focused) return;
  /** @type {(selector: string, name: string, value: string | undefined) => HTMLElement | undefined} */
  const find = (selector, name, value) =>
    [.../** @type {NodeListOf<HTMLElement>} */ (tree.querySelectorAll(selector))]
      .find((element) => element.dataset[name] === value);
  const target = checkId !== undefined
    ? find('[data-check-id]', 'checkId', checkId)
    : find('[data-tree-key]', 'treeKey', treeKey);
  const button = /** @type {HTMLElement | null | undefined} */ (target?.querySelector('.file'));
  (button ?? target)?.focus({ preventScroll: true });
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
function renderNodes(nodes, parent, depth = 0, reviewable = true) {
  const list = document.createElement('ul');
  for (const node of nodes) {
    const item = document.createElement('li');
    if (node.kind === 'group') item.className = 'group-card';
    if (node.kind === 'group' && node.fileCount === 0) {
      item.append(createEmptyGroup(node, depth));
    } else if (node.kind !== 'file') {
      const isComments = node.kind === 'comments';
      // The root with all changes always stays open.
      const isRoot = node.kind === 'directory' && node.path === '';
      const startsClosed = node.kind === 'group' && node.collapsed;
      const directoryRow = document.createElement('div');
      directoryRow.className = 'directory-row';
      if (!isComments) directoryRow.append(createReviewCheckbox(node, depth));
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
      if (isComments) {
        summary.title = 'Unchanged files with open comments';
      } else {
        summary.dataset.id = node.id;
        summary.title = isRoot
          ? 'Open all changes'
          : 'Open ' + (node.kind === 'group' ? 'group' : 'folder') + ' changes';
      }
      if (!isRoot) summary.append(chevron);
      if (node.kind === 'group') {
        summary.classList.add('group');
        summary.append(...createGroupLabel(node, label));
      } else {
        summary.append(label);
      }
      details.append(summary);
      renderNodes(node.children, details, depth + 1, !isComments);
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
      if (reviewable) row.append(createReviewCheckbox(node, depth));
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
        detail.append(stagingState);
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
      appendCommentCount(detail, node.unresolvedComments, 'unresolved');
      appendCommentCount(detail, node.resolvedComments, 'resolved');
      detail.append(counts, ...statuses);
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
    }
    list.append(item);
  }
  parent.append(list);
}

/**
 * @param {Extract<SerializedChangeNode, { kind: 'group' }>} group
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
 * @param {Extract<SerializedChangeNode, { kind: 'group' }>} group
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
  badge.textContent = status === 'unchanged' ? '' : status === 'added'
    ? (stagingState === 'untracked' ? 'U' : 'A')
    : (statusLetters[status] ?? status.slice(0, 1).toUpperCase());
  badge.title = description.charAt(0).toUpperCase() + description.slice(1)
    + (stagingState ? ' · ' + stagingState : '');
  badge.setAttribute('aria-label', badge.title);
  return badge;
}

/**
 * @param {HTMLElement} container
 * @param {number} count
 * @param {'resolved' | 'unresolved'} state
 */
function appendCommentCount(container, count, state) {
  if (count === 0) return;
  const badge = document.createElement('span');
  badge.className = 'comment-count ' + state;
  badge.title = count + ' ' + state;
  badge.setAttribute('aria-label', badge.title + ' comment' + (count === 1 ? '' : 's'));
  const icon = document.createElement('span');
  icon.className = 'codicon codicon-comment-discussion';
  icon.setAttribute('aria-hidden', 'true');
  const value = document.createElement('span');
  value.textContent = String(count);
  badge.append(icon, value);
  container.append(badge);
}

/**
 * @param {SerializedChangeNode} node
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
targetBranch.addEventListener('change', () => {
  if (targetBranch.value === otherRemoteBranch) {
    targetBranch.value = selectedBranch;
    openBranchPicker('review');
    return;
  }
  selectedBranch = targetBranch.value;
  sendTarget();
});
changeBase.addEventListener('click', () => openBranchPicker('base'));
commit.addEventListener('change', () => {
  if (commit.value === moreCommits) {
    commit.value = selectedCommit;
    vscode.postMessage({ type: 'moreCommits' });
    return;
  }
  selectedCommit = commit.value;
  sendTarget();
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

/** More rows than this are slow to draw, and nobody reads them. */
const maximumBranchRows = 100;
/** The value of the row that lets the extension determine the base. Other rows have a full name. */
const automaticBase = '';
/** @type {BranchPurpose} */
let branchPurpose = 'review';
/** @type {BranchList | undefined} */
let receivedBranches;
/**
 * The full name of what the reviewed branch is compared with.
 * @type {string | undefined}
 */
let currentBase;
/**
 * The value of the row that Enter chooses.
 * @type {string | undefined}
 */
let activeBranch;
/** Signing in can take the focus, which must not close the list. */
let isSigningIn = false;

/** @param {BranchPurpose} purpose */
function openBranchPicker(purpose) {
  branchPurpose = purpose;
  // Otherwise the last list is shown until the new one arrives.
  if (receivedBranches?.purpose !== purpose) receivedBranches = undefined;
  const label = purpose === 'review' ? 'Search remote branches' : 'Search branches to compare with';
  branchPicker.setAttribute('aria-label', purpose === 'review' ? 'Choose a remote branch' : 'Choose a branch to compare with');
  branchSearch.setAttribute('aria-label', label);
  branchSearch.placeholder = label;
  branchPicker.hidden = false;
  branchSearch.value = '';
  activeBranch = undefined;
  drawBranchRows();
  branchList.scrollTop = 0;
  branchSearch.focus();
  vscode.postMessage({ type: 'listBranches', purpose, signIn: false });
}

function closeBranchPicker() {
  branchPicker.hidden = true;
  isSigningIn = false;
}

/** Closes the list with the keyboard, and returns to what opened it. */
function leaveBranchPicker() {
  closeBranchPicker();
  (branchPurpose === 'review' ? targetBranch : changeBase).focus();
}

/** @param {string} value */
function chooseBranch(value) {
  leaveBranchPicker();
  vscode.postMessage(branchPurpose === 'review'
    ? { type: 'target', targetBranch: value }
    : { type: 'chooseBase', ref: value === automaticBase ? undefined : value });
}

/** Lists what can be chosen, with a line of details for each. */
function getBranchItems() {
  const branches = (receivedBranches?.branches ?? []).map(({ ref, name, lastAuthor, lastCommitAge }) => {
    const isCurrent = branchPurpose === 'base' && ref === currentBase;
    return { value: ref, name, author: lastAuthor, details: [isCurrent && 'Current', lastAuthor, lastCommitAge].filter(Boolean).join(', ') };
  });
  return branchPurpose === 'base'
    ? [{ value: automaticBase, name: 'Automatic', author: '', details: 'Closest main branch' }, ...branches]
    : branches;
}

/** Shows the branches with all the words that the user typed. */
function drawBranchRows() {
  const words = branchSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
  const all = getBranchItems();
  const found = all.filter(({ name, author }) => {
    const text = (name + ' ' + author).toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const shown = found.slice(0, maximumBranchRows);
  const { scrollTop } = branchList;
  branchList.replaceChildren(...shown.map(({ value, name, details }, index) => {
    const row = document.createElement('div');
    row.className = 'branch-row';
    row.id = 'branch-row-' + index;
    row.dataset.value = value;
    row.title = name;
    row.setAttribute('role', 'option');
    const label = document.createElement('div');
    label.textContent = name;
    const description = document.createElement('div');
    description.textContent = details;
    row.append(label, description);
    return row;
  }));
  branchList.scrollTop = scrollTop;
  setActiveBranch((shown.find(({ value }) => value === activeBranch) ?? shown[0])?.value);

  const { fetching = true, error } = receivedBranches ?? {};
  const messages = [
    !found.length && !fetching && (all.length ? 'No matching branches.' : 'No remote branches.'),
    found.length > shown.length && 'First ' + shown.length + ' of ' + found.length + '. Search to find others.',
    fetching && 'Fetching…',
    error !== undefined && '⚠ Could not fetch.',
  ].filter(Boolean);
  branchStatus.hidden = !messages.length;
  branchStatus.title = error ?? '';
  /** @type {HTMLElement} */ (branchStatus.firstElementChild).textContent = messages.join(' ');
  fetchAgain.hidden = error === undefined;
}

/** @param {string | undefined} value */
function setActiveBranch(value) {
  activeBranch = value;
  branchSearch.removeAttribute('aria-activedescendant');
  for (const row of getBranchRows()) {
    const isActive = row.dataset.value === value;
    row.setAttribute('aria-selected', String(isActive));
    if (isActive) branchSearch.setAttribute('aria-activedescendant', row.id);
  }
}

function getBranchRows() {
  return /** @type {HTMLElement[]} */ ([...branchList.children]);
}

branchSearch.addEventListener('input', () => {
  activeBranch = undefined;
  drawBranchRows();
  branchList.scrollTop = 0;
});
branchList.addEventListener('click', (event) => {
  const value = findClosest(event.target, '.branch-row')?.dataset.value;
  if (value !== undefined) chooseBranch(value);
});
fetchAgain.addEventListener('click', () => {
  isSigningIn = true;
  // The button disappears while fetching.
  branchSearch.focus();
  vscode.postMessage({ type: 'listBranches', purpose: branchPurpose, signIn: true });
});
branchPicker.addEventListener('focusout', (event) => {
  const next = /** @type {Node | null} */ (event.relatedTarget);
  if (branchPicker.contains(next) || (!next && isSigningIn)) return;
  closeBranchPicker();
});
branchPicker.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    leaveBranchPicker();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const rows = getBranchRows();
    if (!rows.length) return;
    const step = event.key === 'ArrowDown' ? 1 : rows.length - 1;
    const row = rows[(rows.findIndex(({ dataset }) => dataset.value === activeBranch) + step) % rows.length];
    setActiveBranch(row.dataset.value);
    row.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter' && event.target !== fetchAgain && !event.isComposing) {
    if (activeBranch !== undefined) chooseBranch(activeBranch);
  } else {
    // After a click on the scroll bar, typing still searches.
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
  viewConfigMenu.hidden = true;
}

/** When the menu closed because it lost the focus. */
let focusLostAt = -Infinity;

function toggleViewConfigs() {
  // A click on the icon in the title bar first takes the focus, which already closes the menu.
  const isJustClosed = performance.now() - focusLostAt < 500;
  if (!viewConfigMenu.hidden || isJustClosed) {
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
  closeViewConfigs();
  focusLostAt = performance.now();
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

function sendTarget() {
  vscode.postMessage({
    type: 'target',
    targetBranch: targetBranch.value,
    commit: commit.value
  });
}

window.addEventListener('message', (event) => {
  /** @type {ViewMessage} */
  const message = event.data;
  if (message.type === 'controls') {
    mode.value = message.mode;
    updateVisibility();
    showBranches(message);
    currentBase = message.base?.ref;
    baseName.textContent = message.base ? 'vs ' + message.base.name : '';
    baseName.title = baseName.textContent;
    showCommits(message);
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
  } else if (message.type === 'nodes') {
    showNodes(message.nodes);
  } else if (message.type === 'status') {
    status.textContent = message.message;
    warning.hidden = !message.warning;
    warning.textContent = message.warning ? '⚠ ' + message.warning.text : '';
    warning.title = message.warning ? message.warning.details : '';
    showInvalidViewConfig(message.invalidViewConfig);
  }
});

vscode.postMessage({ type: 'ready' });
