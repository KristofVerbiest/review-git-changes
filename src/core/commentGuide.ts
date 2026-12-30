/**
 * Tells an agent how to answer and write comments. It is in the folder with comments, because an
 * agent only gets the path of that folder. The format is the short one of {@link parseCommentFile}.
 */
export const commentGuide = `# Comments of a code review

Each other Markdown file in this folder is a comment on some lines of code in this repository.
The user reads and answers them in VS Code, with the extension
[Review Git Changes](https://github.com/KristofVerbiest/review-git-changes).

Do not delete comments, also not after you fixed something. The user does that.

## Reply to a comment

Write your reply at the end of its file, below the last heading \`## Agent\`. Add that heading when the
last comment is from the user (\`## You\`). Leave the rest of the file as it is.

A comment with the line \`Status: resolved\` is done, so you can skip it. Only the user adds or removes that line.

## Write a new comment

Create one file for each comment in this folder. Name it after the commented file and line, such as
\`cart.ts-17.md\`, and use another name when that file exists. This is a complete example:

\`\`\`\`markdown
# The total ignores the quantity

File: src/cart.ts:17-18

\`\`\`
  const total = items.length;
  return total;
\`\`\`

## Agent

An item that is ordered twice only counts once here.
\`\`\`\`

- The title is a short summary in your own words. The user sees it in a list.
- \`File:\` has the path from the root of the repository, with forward slashes, and the line numbers.
  For one line, that is \`File: src/cart.ts:17\`.
- The code block has exactly the commented lines, with their indentation. The comment is shown where
  this code is. When the code itself has a line with \`\`\`, use a longer fence around it.
- Comment on the code as it is after the change. For code that was removed, add the line
  \`Side: before the change\` below \`File:\`, and use the old line numbers.
- The comment itself is Markdown.
`;
