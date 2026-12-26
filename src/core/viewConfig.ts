import { parse, type ParseError } from 'jsonc-parser';

/** The name of a group, and the patterns that decide which files are in it. */
export interface GroupRule {
  readonly name: string;
  /** Globs that are compared with the path from the root of the repository. */
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  /** Whether the group is closed at first. */
  readonly collapsed: boolean;
}

export interface ViewConfig {
  readonly groups: readonly GroupRule[];
}

/** The text of a new view config. The comments explain it to people and to agents. */
export const exampleViewConfig = `// Groups changed files when reviewing them in VS Code with the extension Review Git Changes:
// https://marketplace.visualstudio.com/items?itemName=kristofverbiest.review-git-changes
{
  // Groups are shown in this order. A file goes to the first group that matches it.
  // Files that match no group are shown last, in "Other".
  // Patterns are compared with the path from the root of the repository, such as "src/domain/order.ts".
  // "docs/**" matches everything in the folder docs, and "**/*.md" matches .md files in every folder.
  "groups": [
    {
      "name": "Specs",
      "include": ["docs/specs/**"]
    },
    {
      "name": "Domain model",
      "include": ["src/domain/**"],
      // Excluded here, so that these files go to a group below.
      "exclude": ["**/generated/**"]
    },
    {
      "name": "Generated code",
      "include": ["**/generated/**"],
      // Optional: the group is closed at first.
      "collapsed": true
    }
  ]
}
`;

/** Reads the text of a view config file. Returns undefined when it is invalid. */
export function parseViewConfig(text: string): ViewConfig | undefined {
  const errors: ParseError[] = [];
  // Some editors start a file with a byte order mark, which is not valid JSON.
  const config: unknown = parse(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
  if (errors.length > 0 || !hasOnly(config, ['groups']) || !Array.isArray(config.groups)) {
    return undefined;
  }
  const groups = config.groups.map(toGroupRule).filter((rule) => rule !== undefined);
  // The view identifies a group by its name.
  const names = new Set(groups.map(({ name }) => name));
  return names.size === config.groups.length ? { groups } : undefined;
}

function toGroupRule(value: unknown): GroupRule | undefined {
  // An unknown property is refused, because a misspelled "exclude" would go unnoticed otherwise.
  if (!hasOnly(value, ['name', 'include', 'exclude', 'collapsed'])) {
    return undefined;
  }
  const { name, include, exclude = [], collapsed = false } = value;
  return isText(name)
    && isTextList(include) && include.length > 0
    && isTextList(exclude)
    && typeof collapsed === 'boolean'
    ? { name, include, exclude, collapsed }
    : undefined;
}

function hasOnly(value: unknown, properties: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).every((property) => properties.includes(property));
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText);
}
