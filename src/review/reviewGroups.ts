import picomatch from 'picomatch';
import type { GroupRule } from '../core/viewConfig';
import type { FileChange } from '../git/comparison';
import { buildReviewTree, type ReviewTreeNode } from './reviewTree';

/** Changed files that belong together, in their original folders. */
export interface GroupNode {
  readonly kind: 'group';
  readonly id: string;
  readonly label: string;
  /** Whether the group is closed until the user opens it. */
  readonly collapsed: boolean;
  readonly children: readonly ReviewTreeNode[];
}

/** Not based on a name, because a rule can also be called "Other". */
const otherGroupId = 'other-group';

/**
 * Divides files into groups. Each file is in the group of the first rule that matches it, or
 * else in "Other", which is left out when it is empty. Without rules or files there are no groups.
 */
export function buildGroups(
  changes: readonly FileChange[],
  rules: readonly GroupRule[],
): GroupNode[] {
  if (changes.length === 0 || rules.length === 0) {
    return [];
  }
  const groups = rules.map((rule) => ({
    id: `group:${rule.name}`,
    label: rule.name,
    collapsed: rule.collapsed,
    matches: createMatcher(rule),
    changes: [] as FileChange[],
  }));
  const other = { id: otherGroupId, label: 'Other', collapsed: false, changes: [] as FileChange[] };
  for (const change of changes) {
    (groups.find(({ matches }) => matches(change.path)) ?? other).changes.push(change);
  }
  return [...groups, ...(other.changes.length > 0 ? [other] : [])]
    .map(({ id, label, collapsed, changes: grouped }) => ({
      kind: 'group',
      id,
      label,
      collapsed,
      children: buildReviewTree(grouped, id),
    }));
}

function createMatcher({ include, exclude }: GroupRule): (path: string) => boolean {
  return picomatch(include.map(escapeParentheses), {
    ignore: exclude.map(escapeParentheses),
    // Also match names that start with a dot, such as .github.
    dot: true,
    // Give the same result on every platform.
    windows: false,
    // A rule has "exclude" instead of patterns that start with an exclamation mark.
    nonegate: true,
  });
}

/** Parentheses have a special meaning in the library, but are also used in folder names. */
function escapeParentheses(pattern: string): string {
  return pattern.replace(/\\?([()])/g, '\\$1');
}
