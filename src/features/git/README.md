# Git widget

The Git widget keeps the state of the current repository beside the conversation. It appears when the selected workspace is a Git repository, and its rail badge counts modified files plus commits waiting to be pushed.

## What it shows

- the current branch and whether the working tree is clean;
- added, modified, deleted, and renamed files, with line counts when Git provides them;
- line-numbered, syntax-colored textual diffs for added and modified working-tree and unpushed-commit files, expandable inline beneath each file row, with collapsed counts for unchanged lines between hunks and word-level highlights on one-line replacements;
- the expanded file row pinned at the top of the scrolling panel for as long as its own diff is on screen, so it can be collapsed without scrolling back to it;
- commits no remote reference contains, including their subject and changed files, so a branch that was never pushed still lists its own commits;
- action errors without closing the panel or losing the current selection.

Deleted and renamed files remain visible but are not selectable because the widget does not request a textual diff for them.

## What you can do

- refresh repository state manually;
- commit all current changes with a message;
- push every commit no remote reference contains;
- discard one file or all uncommitted changes;
- reset the latest unpushed commit while keeping its changes in the working tree;
- revert any listed unpushed commit by creating an inverse commit.

Discard, reset, and revert ask for confirmation. Discard is destructive and can delete new files. Failed commands stay visible in the widget so the conversation can remain in context.

## Ownership and data flow

`App.tsx` loads and mutates Git state through `src/api.ts`. `GitWidget` owns commit message, action state, and errors. Each file disclosure owns its expanded state and loaded diff. Public response shapes live in `shared/types.ts`.

The [Git backend capability](/server/features/git/README.md) runs the validated Git commands in the selected workspace. Unified diff parsing remains pure in `git-diff.ts`. `GitDiff.tsx` renders the rows and reuses the shared `CodeLines` renderer for syntax colors, so files whose language it does not register stay plain.

Focused coverage: `test/git-sidebar.test.ts` and `test/git.test.ts`.
