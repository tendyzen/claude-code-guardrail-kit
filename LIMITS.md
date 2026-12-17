# Limits

Read this before you install the kit, and give it to the client.

## What this kit is not

- It is **not a security product**. It lowers the chance of three common accidents: a run that stalls on a prompt about an `rm` with an unguarded variable; a run that waits for an answer to a question nobody will give; and Claude reading a secret file, or pushing or publishing, without a person's yes. It does not make an unattended Claude run safe.
- It comes with **no warranty**. Use it at your own risk.

## What each part does not stop

**rm-guard.sh**

- It looks at the `rm` command text only. It does not stop `rm -rf` of a literal path such as `rm -rf /`, or a path built a way it cannot read (a variable set in a script file, a command run by another program).
- It does not look at other ways to delete: `find -delete`, `git clean`, `mv` to a bad place, a script that deletes, or a language's own delete call.
- It checks that a variable is *written* with the guard `${VAR:?}`. It does not check what the variable holds. A guarded variable that holds `/` still deletes `/`. In `"${A:?}/$b"` the first variable is the guard and the second is not checked.
- It checks `rm` with a recursive or force flag only. A bare `rm $VAR` with no `-r`, `-R` or `-f` is not checked.
- It reads a shell command as text and can be wrong. It may refuse a safe command (Claude then rewrites it), and it may pass an odd form it does not follow. A form it does not follow goes through; a parser error does not, and is stopped as the `node` line below says.
- It does not defend against a command written to dodge it. These forms pass: a variable used as the command word (`R=rm; $R -rf $S/x`), a flag glued to a variable (`rm -rf$IFS$S`), and a heredoc that feeds a shell (`bash <<EOF` with `rm` in the body). It reads the commands that Claude writes in the ordinary way, including `sudo`, `doas`, `env`, `busybox`, `timeout`, `su -c`, `bash -c`, `eval`, `xargs`, `find -exec`, backticks and `$( )`.
- It works on the `Bash` tool only.
- It needs `node` on the PATH that Claude Code gives its hooks. When the hook cannot do its job it says so and stops the command: with no `node`, a payload that is not JSON, a parser error or a `node` crash, it exits 2 and writes one line that names the fault. With no `node` it stops only a command that holds `rm`; any other command passes. It never passes silently on its own error.
- It has no ask rule behind it for `rm -rf`. A literal `rm -rf path` runs unless Claude Code's own check stops it.

**The permission rules**

- They match the start of a command. A command wrapped in another command, or written another way, may not match.
- Deny rules for `Read(...)` stop Claude's own Read tool. They do not stop a shell command such as `cat .env` unless a rule for it is added.
- The allow rules for `git diff` and `git log` match every option. `git diff --no-index /dev/null <file>` prints any file the user can read, and `--output=<file>` makes `git diff` and `git log` write a file, both with no question.
- The force-push deny rules match only a command that starts with `git push --force` or `git push -f`. Another spelling falls to the ask rule for `git push`, which asks a person.
- They cannot stop a person or a script outside Claude.

**AskUserQuestion deny**

- It stops Claude from asking. It does not make the answer right. Claude decides alone, so a wrong guess is possible. The CLAUDE.md template tells Claude to write the choice, or the question it could not ask, in its report.

**Status line**

- It shows facts. It does not limit anything. The cost is what Claude Code reports; it can differ from the bill. A `git status` that fails or runs past 2 seconds shows `(? changed)`.

## What nothing here filters

- **Network and DNS.** The kit does not filter network traffic, web requests, downloads or DNS. Claude can still reach any host that the machine can reach.
- **Secrets in other places.** Only the paths in the deny list are covered. A secret in another file, in the shell history or in an environment variable is not.
- **The machine.** The kit does not sandbox files, processes or users. For unattended work, run Claude in a container or a throw-away machine with only the access it needs.
- **Code quality.** The kit does not review code. Tests and a person do.

## Keeping it working

- The test files check the kit against Claude Code's hook format as of the time you install it. If a Claude Code update changes the format, run the tests and the screen check in `INSTALL.md` again.
- Treat the permission rules as a starter set. Check them against the client's work before you rely on them.
