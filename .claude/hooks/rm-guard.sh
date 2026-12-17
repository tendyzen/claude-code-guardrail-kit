#!/usr/bin/env bash
# rm-guard.sh - Claude Code PreToolUse hook (matcher: Bash). What it does: it refuses an rm
# command whose path holds an unguarded shell variable, and tells Claude how to write it safely.
#
# Why: Claude Code asks "Dangerous rm operation on possibly-empty variable path: $S/$c - Do you
# want to proceed?" before it runs such a command. In an unattended run nobody answers, and the
# run sits there. No allow rule suppresses that prompt. The documented pass is a guarded
# expansion, "${VAR:?}": the shell stops when VAR is empty. This hook turns the stuck prompt
# into a one-line denial that Claude can fix by itself.
#
# Deny when ALL hold, in one simple command of the line:
#   - the command word is `rm` (after env assignments; sudo, doas, env, busybox, timeout, command,
#     time, nohup, nice and xargs with their flags and flag arguments; and the keywords then, do,
#     else, if, while, `!`, `{` and `(`; `bash -c "..."`, `sh -c`, `su -c`, `eval`, `find -exec`,
#     backtick bodies and $( ) bodies, also inside double quotes, are parsed again as commands);
#   - a flag is -r, -R, --recursive, -f or --force, or a GNU prefix of a long one such as
#     --recurs (a bare `rm file.txt` is never touched);
#   - a path argument whose FIRST variable reference ($NAME or ${NAME...}, outside single
#     quotes) is not written ${NAME:?...}. "${S:?}/$c" passes: the anchored prefix is the guard.
# A command that holds a form this parser cannot follow safely (backticks inside double quotes,
# eval, sh -c, xargs) gets a second look: any unguarded $VAR on an rm -r/-f chunk anywhere in
# the text denies. Everything else passes the original hook payload through byte-identical.
# The hook can only deny; it never allows or rewrites. It reads stdin, writes stdout, no files.
#
# Its own faults are loud, never silent. The hook exits 2 with one stderr line (Claude Code then
# blocks the command and shows the line) when: the payload is not JSON; the command is not text;
# the parser throws; node exits non-zero. When node is not on the hook's PATH the hook cannot
# check anything: it exits 2 if the payload holds the word rm, and passes a payload that does not.
# A payload with no command at all (a tool that is not Bash) passes through.
set -u

IFS= read -r -d '' payload || true

fault() { printf 'rm-guard: %s\n' "$1" >&2; exit 2; }

if ! command -v node >/dev/null 2>&1; then
  # Builtins only: this branch must work with an empty PATH. \n, \r, \t are JSON escapes in the raw text.
  node_missing_re='(^|[^[:alnum:]_]|\\[nrt])rm($|[^[:alnum:]_])'
  if [[ $payload =~ $node_missing_re ]]; then
    fault 'node is not on the hook PATH, so the rm check cannot run and this command holds rm. Install node 18 or newer, or add it to the PATH Claude Code gives hooks, then retry.'
  fi
  printf '%s' "$payload"
  exit 0
fi

read -r -d '' JS <<'JS'
let d = '';
process.stdin.on('data', c => d += c);
process.stdin.on('end', () => {
  const faultLine = m => { process.stdout.write('GUARD-FAULT: ' + m); };
  let j;
  try { j = JSON.parse(d); } catch (e) { return faultLine('the hook payload is not JSON, so the rm check cannot run. Update Claude Code, or remove this hook from .claude/settings.json.'); }
  try {
    if (process.env.RM_GUARD_SELFTEST_THROW) throw new Error('selftest');
    const cmd = j && j.tool_input && j.tool_input.command;
    if (cmd === undefined || cmd === null) return;
    if (typeof cmd !== 'string') return faultLine('the hook payload has a command that is not text, so the rm check cannot run. Update Claude Code, or remove this hook from .claude/settings.json.');
    if (!/\brm\b/.test(cmd) && !/\brm\b/.test(cmd.replace(/['"\\]/g, ''))) return;
    const hit = findUnguardedRm(cmd);
    if (!hit) return;
    const name = hit.name;
    const reason = 'Claude Code prompts on an unguarded variable in an rm path, and nobody can answer that prompt in an unattended run. ' +
      'Write it "${' + name + ':?}" (e.g. rm -rf "${' + name + ':?}/sub") or use the literal path, then retry.';
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }));
  } catch (e) { faultLine('the parser threw (' + String(e && e.message).replace(/\s+/g, ' ').slice(0, 80) + '), so the rm check cannot run. Report this command, or remove this hook from .claude/settings.json.'); }
});

// The index of the ")" that closes a "(" whose body starts at `start`, or -1. Quotes, escapes
// and nested $( ) inside the body are skipped.
function matchParen(s, start) {
  let depth = 1;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === "'") { const e = s.indexOf("'", i + 1); if (e === -1) return -1; i = e; continue; }
    if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\') i++;
        else if (s[i] === '$' && s[i + 1] === '(') { const e = matchParen(s, i + 2); if (e === -1) return -1; i = e; }
      }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

// `open` is the index of the first "(" of "((". Returns the index of the last ")" of the matching
// "))" when the span is plain arithmetic (so a "<<" in it is a shift, not a heredoc), else -1.
function arithEnd(s, open) {
  const e = matchParen(s, open + 1);
  if (e === -1 || s[e - 1] !== ')') return -1;
  if (/\$\(|`|\brm\b/.test(s.slice(open + 2, e - 1))) return -1;
  return e;
}

// A word is { plain, expandable }: plain = quotes removed; expandable = what the shell would
// expand a $ in (single-quoted text and backslash-escaped chars dropped).
function tokenize(cmd) {
  const cmds = [];
  const subs = []; // bodies of $( ) inside double quotes: parsed again as commands
  let words = [], plain = '', exp = '', inWord = false;
  let q = null;
  let heredocs = [];
  const endWord = () => { if (inWord) { words.push({ plain, expandable: exp }); } plain = ''; exp = ''; inWord = false; };
  const endCmd = () => { endWord(); if (words.length) cmds.push(words); words = []; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q === "'") { if (c === "'") q = null; else { plain += c; } inWord = true; continue; }
    if (q === '"') {
      if (c === '"') { q = null; continue; }
      if (c === '\\' && i + 1 < cmd.length && /["\\$`]/.test(cmd[i + 1])) { plain += cmd[i + 1]; i++; continue; }
      if (c === '$' && cmd[i + 1] === '(' && cmd[i + 2] !== '(') {
        // $( ) inside double quotes runs a command: keep the span in the word, parse the body too
        const e = matchParen(cmd, i + 2);
        const end = e === -1 ? cmd.length - 1 : e;
        subs.push(cmd.slice(i + 2, e === -1 ? cmd.length : e));
        const span = cmd.slice(i, end + 1);
        plain += span; exp += span; i = end; continue;
      }
      plain += c; exp += c; continue;
    }
    if (c === '\\') { if (i + 1 < cmd.length) { plain += cmd[i + 1]; i++; inWord = true; } continue; }
    if (c === "'") { q = "'"; inWord = true; continue; }
    if (c === '"') { q = '"'; inWord = true; continue; }
    if (c === '#' && !inWord) { while (i < cmd.length && cmd[i] !== '\n') i++; i--; continue; }
    if (c === '$' && cmd[i + 1] === '(' && cmd[i + 2] === '(') {
      // $(( )) is arithmetic: a "<<" inside it is a shift, not a heredoc
      const e = arithEnd(cmd, i + 1);
      if (e !== -1) { const span = cmd.slice(i, e + 1); plain += span; exp += span; inWord = true; i = e; continue; }
    }
    if (c === '(' && cmd[i + 1] === '(' && !inWord && words.length === 0) {
      const e = arithEnd(cmd, i);
      if (e !== -1) { i = e; continue; }
    }
    if (c === '<' && cmd[i + 1] === '<' && cmd[i + 2] === '<') {
      // here-string: the operator is a redirection word, and no heredoc body follows
      endWord(); words.push({ plain: '<<<', expandable: '' }); i += 2; continue;
    }
    if (c === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<') {
      // heredoc: read the delimiter word, skip the body at the next newline
      endWord();
      let j = i + 2; if (cmd[j] === '-') j++;
      while (cmd[j] === ' ' || cmd[j] === '\t') j++;
      let delim = '';
      while (j < cmd.length && !/[\s;&|()<>]/.test(cmd[j])) { if (!/['"\\]/.test(cmd[j])) delim += cmd[j]; j++; }
      if (delim) heredocs.push(delim);
      i = j - 1; continue;
    }
    if (c === '\n') {
      endCmd();
      while (heredocs.length) {
        const delim = heredocs.shift();
        for (;;) {
          const nl = cmd.indexOf('\n', i + 1);
          const line = cmd.slice(i + 1, nl === -1 ? cmd.length : nl);
          i = nl === -1 ? cmd.length : nl;
          if (line.trim() === delim || nl === -1) break;
        }
      }
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '{' && !inWord && /\s/.test(cmd[i + 1] || ' ')) { endCmd(); continue; }
    if (c === '`') { endCmd(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    inWord = true; plain += c; exp += c;
  }
  endCmd();
  for (const body of subs) cmds.push(...tokenize(body));
  return cmds;
}

const SKIP = new Set(['sudo', 'doas', 'env', 'busybox', 'timeout', 'command', 'exec', 'time', 'nohup', 'nice', 'xargs', 'builtin', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}']);
// Wrappers whose own flags precede the real command, and which of those flags take an argument.
const WRAPPER_ARGFLAG = {
  sudo: /^-[ughpCDRTU]$/, doas: /^-[uC]$/, env: /^-[uCS]$/, nice: /^-n$/, xargs: /^-[INPLsdEa]$/, timeout: /^-[ks]$/,
  command: null, exec: null, time: null, nohup: null, busybox: null,
};
// The same wrappers' long flags that take their argument as the next word (--user=root is one word).
const WRAPPER_LONG_ARGFLAG = {
  sudo: /^--(user|group|host|prompt|chdir|chroot|role|type|other-user|close-from|command-timeout|login-class)$/,
  env: /^--(unset|chdir|split-string|argv0)$/, timeout: /^--(kill-after|signal)$/,
};
// GNU rm takes any unambiguous prefix of a long flag: --recurs, --forc.
const isLongRecForce = a => a.length >= 3 && /^--/.test(a) && ('--recursive'.startsWith(a) || '--force'.startsWith(a));

function firstVar(exp) {
  // The first $NAME / ${NAME...} in the expandable text; returns { name, guarded } or null.
  const re = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])([^}]*)\}|([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-]))/;
  const m = re.exec(exp);
  if (!m) return null;
  const name = m[1] || m[3];
  const guarded = m[1] !== undefined && /^:\?/.test(m[2] || '');
  return { name, guarded };
}

const SHELLS = /(^|\/)((ba|z|da|k)?sh|su)$/;

function findUnguardedRm(cmd, depth = 0) {
  if (depth > 4) return null;
  for (const words of tokenize(cmd)) {
    let i = 0, prev = '';
    while (i < words.length) {
      const p = words[i].plain;
      if (SKIP.has(p) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(p)) { prev = p; i++; continue; }
      if (/^-/.test(p) && Object.prototype.hasOwnProperty.call(WRAPPER_ARGFLAG, prev)) {
        if (WRAPPER_ARGFLAG[prev] && WRAPPER_ARGFLAG[prev].test(p)) i++; // its argument
        else if (WRAPPER_LONG_ARGFLAG[prev] && WRAPPER_LONG_ARGFLAG[prev].test(p)) i++;
        i++; continue;
      }
      if (prev === 'timeout' && /^\d+(\.\d+)?[smhd]?$/.test(p)) { i++; continue; } // its duration
      break;
    }
    if (i >= words.length) continue;
    const w = words[i].plain;
    if (SHELLS.test(w)) {
      // bash -c "rm -rf $X": the string after the -c flag is a command line of its own
      for (let k = i + 1; k < words.length; k++) {
        const a = words[k].plain;
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a) && words[k + 1]) {
          const hit = findUnguardedRm(words[k + 1].plain, depth + 1);
          if (hit) return hit;
          break;
        }
      }
      continue;
    }
    if (w === 'eval') {
      const hit = findUnguardedRm(words.slice(i + 1).map(x => x.plain).join(' '), depth + 1);
      if (hit) return hit;
      continue;
    }
    if (/(^|\/)find$/.test(w)) {
      // find ... -exec CMD ... ; (or +): CMD is a command line of its own
      for (let k = i + 1; k < words.length; k++) {
        if (!/^-(exec|execdir|ok|okdir)$/.test(words[k].plain)) continue;
        const seg = [];
        let e = k + 1;
        while (e < words.length && words[e].plain !== ';' && words[e].plain !== '+') seg.push(words[e++].plain);
        const hit = findUnguardedRm(seg.join(' '), depth + 1);
        if (hit) return hit;
        k = e;
      }
      continue;
    }
    if (w !== 'rm' && !/(^|\/)rm$/.test(w)) continue;
    let hasFlag = false;
    const paths = [];
    let noMoreFlags = false;
    for (let k = i + 1; k < words.length; k++) {
      const a = words[k];
      if (/^\d*[<>]/.test(a.plain)) { if (/^\d*[<>]+&?\d*$/.test(a.plain)) k++; continue; } // redirection
      if (!noMoreFlags && a.plain === '--') { noMoreFlags = true; continue; }
      if (!noMoreFlags && /^-/.test(a.plain)) {
        if (isLongRecForce(a.plain) || /^-[A-Za-z]*[rRf]/.test(a.plain) && !/^--/.test(a.plain)) hasFlag = true;
        continue;
      }
      paths.push(a);
    }
    if (!hasFlag) continue;
    for (const p of paths) {
      const v = firstVar(p.expandable);
      if (v && !v.guarded) return { name: /^[A-Za-z_]/.test(v.name) ? v.name : 'VAR' };
    }
  }
  return depth === 0 ? opaqueFallback(cmd) : null;
}

// A second look at a command that holds a form the tokenizer cannot follow (a backtick inside
// double quotes, eval, sh -c, xargs): any rm chunk with an -r/-R/-f flag and an unguarded $VAR
// denies, wherever it sits in the text. Over-denying here costs Claude one rewrite.
function opaqueFallback(cmd) {
  if (!/`|\beval\b|\b(?:ba|z|da|k)?sh\b[^;&|\n]*\s-[A-Za-z]*c\b|\bxargs\b/.test(cmd)) return null;
  const re = /(?:^|[\s`"'\/(;&|])rm(?=\s)([^;&|\n`]*)/g;
  let m;
  while ((m = re.exec(cmd))) {
    const toks = m[1].split(/\s+/).filter(Boolean);
    const flagged = toks.some(t => isLongRecForce(t) || /^-[A-Za-z]*[rRf]/.test(t) && !/^--/.test(t));
    if (!flagged) continue;
    for (const t of toks) {
      if (/^-/.test(t)) continue;
      const v = firstVar(t.replace(/'[^']*'/g, '').replace(/\\./g, ''));
      if (v && !v.guarded) return { name: /^[A-Za-z_]/.test(v.name) ? v.name : 'VAR' };
    }
  }
  return null;
}
JS

out="$(printf '%s' "$payload" | node -e "$JS" 2>/dev/null)"
rc=$?
if [ "$rc" -ne 0 ]; then
  fault "node exited with code $rc, so the rm check cannot run. Run node --version; install node 18 or newer if it fails."
fi
case "$out" in
  'GUARD-FAULT: '*) fault "${out#GUARD-FAULT: }" ;;
esac
if [ -n "$out" ]; then
  printf '%s' "$out"
  exit 0
fi

printf '%s' "$payload"
exit 0
