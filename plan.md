# Implementation plan

## Working method

- Work in **milestones**: large, independently evaluable increments.
- Before each milestone starts, define a small detailed plan for that milestone.
- Stop after each milestone for evaluation.
- Start the next milestone only after the previous milestone is accepted.
- Commit only after the milestone evaluation gate passes.

## Milestones

### 1. Extension foundation

Create the VS Code extension project and establish the basic extension structure.

Detailed plan: [milestone-1-plan.md](./milestone-1-plan.md).

### 2. Git comparison engine

Use local Git tooling to provide branch, commit, and uncommitted change data.

Detailed plan: [milestone-2-plan.md](./milestone-2-plan.md).

Evaluation: each review mode produces the correct changed-file set and revision content, including the merge-base rule and clear handling when no merge base exists.

### 3. Review interface

Add the review UI and editor diff navigation for the local changed files.

Detailed plan: [milestone-3-plan.md](./milestone-3-plan.md).

Evaluation: reviewers can select a comparison, browse changed files, open accurate diffs, and navigate using the current checkout's normal VS Code features.

### 4. Viewed-file state

Add persistent viewed-file state associated with the local checkout.

Evaluation: viewed state works in every review mode, persists across VS Code sessions, and remains correct for the local repository and review target.

### 5. Reliability and release polish

Cover error handling, tests, packaging, and user-facing behavior.

Evaluation: common Git and repository failures are clear, focused tests pass, and the extension can be packaged and used in a clean VS Code environment.
