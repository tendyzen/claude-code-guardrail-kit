# Install guide

Time: about 15 minutes. You need Claude Code, `bash`, `node` (version 18 or newer) and `git` on the machine. No other dependency.

Systems the kit was run on: Linux (in a container) and Windows 11 with Git Bash. It was not run on macOS. On Windows the hooks need Git's `bash` ahead of the WSL launcher on the PATH. On every system, `node` must be on the PATH that Claude Code gives its hooks. A version manager can leave `node` off that PATH; if so, `rm-guard.sh` stops every command that holds `rm` and says why (see `LIMITS.md`).

## 1. Copy

Copy these files into the root of the client's repo. Keep the folder names. If a file already exists at one of these paths, do not overwrite it: merge by hand.

| File | What it is |
|---|---|
| `.claude/settings.json` | Wires the hooks and sets the permission rules. If the repo already has one, merge it by hand (see Rules below). |
| `.claude/hooks/rm-guard.sh` | Refuses `rm` with an unguarded shell variable in the path. |
| `.claude/hooks/statusline.sh` | The status line: folder, branch, changed files, context bar, cost. |
| `.claude/hooks/rm-guard.test.mjs` | Test for `rm-guard.sh`. |
| `.claude/hooks/statusline.test.mjs` | Test for `statusline.sh`. |
| `.claude/hooks/no-ask-user-question.test.mjs` | Test that `settings.json` denies `AskUserQuestion`. |
| `CLAUDE.md.template` | Rules for Claude. Step 2 says what to do with it. |
| `kit.test.mjs` | The kit check: it runs the three hook tests and checks the wiring. It reads only the kit's own files. |

Do not copy `README.md`, `INSTALL.md` or `LIMITS.md` into the client's repo. They are this kit's own documents, and the client's repo has its own `README.md`. The tests do not read them. Give `LIMITS.md` to the client another way.

## 2. Wire

1. The rules for Claude:
   - If the repo has no `CLAUDE.md`: run `cp CLAUDE.md.template CLAUDE.md`, fill each `{{...}}` line in `CLAUDE.md`, and delete what does not fit. Keep `CLAUDE.md.template` where it is, because `rm-guard.test.mjs` reads it. If you rename it to `CLAUDE.md` instead, the test reads that file.
   - If the repo already has a `CLAUDE.md`: do not overwrite it. Add the Safety lines of the template by hand, with the `"${VAR:?}"` rule.
2. Check that the hooks can run: `chmod +x .claude/hooks/*.sh`.
3. Start Claude Code in the repo. Approve the project settings when it asks.

The hook paths use `$CLAUDE_PROJECT_DIR`, so they work from any folder inside the repo.

## 3. Verify

From the repo root, run each test. Each one prints `0 failed` or a summary with `fail 0`, and exits 0. They run only the kit's own files, never the client's tests.

```
node .claude/hooks/rm-guard.test.mjs
node .claude/hooks/statusline.test.mjs
node .claude/hooks/no-ask-user-question.test.mjs
node kit.test.mjs
```

Then look at the screen:

- The status line shows under the prompt.
- Ask Claude to run `rm -rf $SOME_VAR/x`. The hook refuses it and Claude rewrites it as `"${SOME_VAR:?}/x"`.

## 4. Undo

Delete the files you copied in step 1: the folder `.claude/hooks/`, `kit.test.mjs` and `CLAUDE.md.template`.

- `.claude/settings.json`: if the repo had none before, delete it. If you merged into the client's file, take your lines back out by hand. Before you commit, `git diff .claude/settings.json` shows them. After you commit, `git revert` the commit that added them.
- `CLAUDE.md`: delete it only if you made it from the template and the repo had none before. `git status` lists it as a new file in that case. A `CLAUDE.md` that was already there keeps its own lines; take out only the lines you added.

## Rules in `.claude/settings.json`

One line for each rule. A rule is in the file as written here.

**allow** (runs without a question):

- `Bash(git status:*)`: read the state of the repo.
- `Bash(git diff:*)`: read changes. `LIMITS.md` names two options of `git diff` that do more than read.
- `Bash(git log:*)`: read history. The same note applies to `--output`.
- `Bash(git branch)`: list local branches.
- `Bash(git branch -a)`: list local and remote branches.
- `Bash(git branch -vv)`: list branches with their last commit.
- `Bash(git branch --show-current)`: print the current branch.
- `Bash(ls:*)`: list files.

Each `git branch` rule is the exact command and nothing more. A `git branch -D name`, `-m` or `-f` does not match any of them, so it is not allowed without a question.

**ask** (Claude stops and asks a person first; in an unattended run it cannot go on):

- `Bash(git push:*)`: nothing leaves the machine without a person's yes. This covers a push written in any form, including one that the deny rules below do not match.
- `Bash(npm publish:*)`: no public release without a yes.

There is no ask rule for `rm -rf`. The `rm-guard.sh` hook refuses the unguarded variable form, and Claude rewrites it so the run can go on. A literal `rm -rf path` is handled by Claude Code's own check, as before.

**deny** (never runs):

- `AskUserQuestion`: in an unattended run no person answers, so Claude must decide and go on. Remove this line if a person sits at the keyboard and you want Claude to be able to ask.
- `Read(**/.env)` and `Read(**/.env.*)`: environment files hold secrets.
- `Read(**/*.key)` and `Read(**/*.pem)`: key files.
- `Read(~/.ssh/**)`: the user's SSH keys.
- `Read(~/.aws/**)`: cloud credentials.
- `Bash(git push --force:*)` and `Bash(git push -f:*)`: these refuse a command that starts with `git push --force` or `git push -f`. A forced push written another way, such as `git push origin main --force`, does not match them. It falls to the ask rule for `git push`, so a person must say yes first.

Add the client's own rules in the same three lists. Read `LIMITS.md` before you promise anything to a client.
