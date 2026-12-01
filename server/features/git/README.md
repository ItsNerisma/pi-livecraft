# Git backend capability

`git.ts` reads repository state and diffs, commits and pushes workspace changes, resets eligible unpushed commits while preserving their changes, and reverts them with inverse commits. It shells out to the installed Git executable in the validated working directory supplied by `server/backend.ts`.

A commit is unpushed when no remote reference contains it, compared with `HEAD --not --remotes`. A local branch with no upstream branch therefore still lists, resets, and reverts its own commits, and a repository without commits returns an empty list instead of failing. Pushing such a branch runs a plain `git push`, whose failure to find a destination or upstream branch is reported back as `pushError`.

HTTP paths and request validation remain in `server/backend.ts`. Main coverage: `test/git.test.ts`.
