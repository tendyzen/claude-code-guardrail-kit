# Claude Code guardrail kit

License: Mozilla Public License 2.0 (MPL-2.0). See LICENSE.

A small set of files you copy into a repo to make unattended Claude Code runs less likely to stall or to do something you did not approve. It is two shell hooks, one settings file with starter permission rules, and a rules template for Claude. Every part has a test, and the kit says plainly what it does not stop.

## What is in it

- **`rm-guard.sh`** refuses `rm -rf` with an unguarded shell variable in the path, such as `rm -rf $BUILD_DIR/cache`. Claude gets a one-line fix and rewrites the command as `rm -rf "${BUILD_DIR:?}/cache"`, so the run goes on. It does not pass silently on its own error: when it cannot check a command that holds `rm`, it stops that command and says why.
- **A deny rule for `AskUserQuestion`**, so an unattended run decides and writes its choice in its report, and does not wait for an answer nobody will give.
- **Starter permission rules**: read-only git commands run without a question, `git push` and `npm publish` need a person's yes, and reads of `.env` files, key files, `~/.ssh` and `~/.aws` are denied.
- **A status line**: folder, branch, changed files, context bar, cost.
- **`CLAUDE.md.template`**: plain working rules for Claude. Tests are the source of truth, changes are surgical, no secrets in commits.
- **Tests**: one for each part, and `kit.test.mjs`, which runs them all and checks the wiring.

## Who it is for

- A person or a small team that lets Claude Code work alone (overnight, in CI, in a container) and has no security staff to build guardrails.
- A person who sets up Claude Code in another person's repo. `INSTALL.md` is written for that case and calls the repo owner "the client". If the repo is yours, you are the client.

## Install

You need Claude Code, `bash`, `node` 18 or newer and `git`. The kit has no other dependency and uses no network. It was run on Linux (in a container) and on Windows 11 with Git Bash. It was not run on macOS.

From the root of your repo, with `KIT` set to the folder that holds this README:

```
KIT=/path/to/guardrail-kit
mkdir -p .claude/hooks
cp -i "$KIT/.claude/settings.json" .claude/
cp -i "$KIT"/.claude/hooks/* .claude/hooks/
cp -i "$KIT/CLAUDE.md.template" "$KIT/kit.test.mjs" .
chmod +x .claude/hooks/*.sh
node kit.test.mjs
```

The last command ends with a summary that holds `fail 0` when the kit is in place. It takes about a minute.

- `cp -i` asks before it overwrites a file. If your repo already has a `.claude/settings.json`, answer no and merge the kit's rules into yours by hand.
- Do not copy this `README.md`, `INSTALL.md` or `LIMITS.md` into your repo. They are the kit's own documents.
- `INSTALL.md` has the full steps: how to use the template, a check on the screen, every rule explained in one line, and how to undo the install.

## What it does not do

Read `LIMITS.md` before you rely on the kit. In short:

- It is **not a security product**, and it comes with **no warranty**.
- It lowers the chance of three accidents: a run that stalls on a prompt about `rm`, a run that waits for an answer, and Claude reading a secret file or pushing without a person's yes.
- It does not filter the network, sandbox the machine, or stop a command that is written to dodge it. For unattended work, run Claude in a container or a throw-away machine with only the access it needs.

## What it has caught

Five real cases, all from December 2026. The first is from live unattended runs. The other four are faults that an independent review found in the first version of the kit itself. They are here because a guardrail is only worth trusting if someone has tried to break it.

**1. A live run: an `rm -rf $VAR` form inside a longer command**

- Situation: in two unattended Claude Code runs, Claude wrote 3 shell commands whose text held `rm -rf` with an unguarded variable inside a script body.
- What the guard did: it refused all 3. The guard on those runs was the earlier copy that this hook was made from.
- Outcome: Claude wrote the files with its file tools and used the guarded form. Both runs went on and finished their work. None of the 3 commands would have deleted anything: the guard reads text, and here it was too strict. `LIMITS.md` says it can be.

**2. A review: 33 command forms against the guard**

- Situation: a reviewer gave the guard 33 command forms as text. Nothing was run.
- What the guard did: the first version let 15 unguarded forms through, among them `echo "$(rm -rf $S/x)"` and `sudo --user root rm -rf $S/x`.
- Outcome: 12 of the 15 are now refused, and each has a test. The other 3 still pass, and `LIMITS.md` names them.

**3. A review: the guard was off and said nothing**

- Situation: `node` was missing from the PATH that the hook gets. A version manager can cause that.
- What the guard did: the first version let every command through and printed nothing. A dead guard looked the same as a working one.
- Outcome: the hook now stops any command that holds `rm` and writes one line that names the fault. A payload it cannot read and a crash in its parser get the same treatment.

**4. A review: the kit's own rule raised the prompt it was made to remove**

- Situation: the first settings file had an ask rule for every `rm -rf`.
- What the guard did: it taught Claude the rewrite `rm -rf "${VAR:?}/x"`, and the ask rule then stopped that same rewrite to ask a person. An unattended run stalled anyway.
- Outcome: the ask rule is gone. `INSTALL.md` and `LIMITS.md` say that a literal `rm -rf path` is left to Claude Code's own check.

**5. A review: the install check harmed the repo it was installed in**

- Situation: the reviewer followed the first install guide in a scratch repo that had its own README and tests.
- What the kit did: the copy step replaced the repo's README, and the kit's check ran the repo's own tests.
- Outcome: the guide now names each file to copy. The check reads only the kit's own files, and a test proves that the repo's README is the same, byte for byte, after an install.
