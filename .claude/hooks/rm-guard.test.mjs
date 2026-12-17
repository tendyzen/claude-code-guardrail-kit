#!/usr/bin/env node
/**
 * rm-guard.test.mjs - tests for rm-guard.sh, the hook that refuses an unguarded variable in an
 * rm path, so Claude Code's prompt ("Dangerous rm operation on possibly-empty variable path")
 * never stops an unattended run. Real subprocess runs of rm-guard.sh with payload fixtures.
 * No network. Reads only the kit's own files. Run: node rm-guard.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(__dirname, '..', '..');
const GUARD = path.join(__dirname, 'rm-guard.sh');

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  PASS  ${msg}`); }
  else { failed++; console.error(`  FAIL  ${msg}`); }
}
function section(name) { console.log(`\n${name}`); }

function run(stdin, env) {
  const r = spawnSync('bash', [GUARD], { input: stdin, encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env });
  return { out: r.stdout, code: r.status, err: r.stderr };
}
// Run the guard with a PATH that holds no program at all, so `node` cannot be found.
// The inner bash is started by its own absolute name ($BASH), so only the guard's own PATH changes.
function runNoNode(stdin) {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-guard-nopath-'));
  try {
    const r = spawnSync('bash', ['-c', 'PATH="$1"; exec "$BASH" "$2"', 'x', empty, GUARD], { input: stdin, encoding: 'utf8' });
    return { out: r.stdout, code: r.status, err: r.stderr };
  } finally { fs.rmSync(empty, { recursive: true, force: true }); }
}
function payloadFor(command) {
  return JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
}
function verdict(command) {
  const p = payloadFor(command);
  const r = run(p);
  if (r.out === p) return { deny: false, code: r.code, reason: '' };
  try {
    const j = JSON.parse(r.out);
    const h = j.hookSpecificOutput || {};
    return { deny: h.permissionDecision === 'deny', code: r.code, reason: h.permissionDecisionReason || '', raw: r.out };
  } catch { return { deny: false, code: r.code, reason: '', garbled: r.out }; }
}

section('1. unguarded variable in an rm path -> deny, with the rewrite hint');
{
  for (const cmd of [
    'rm -rf $S/$c',
    'rm -rf "$S"/*',
    'cd x && rm -r ${DIR}/tmp',
    'rm -fr "$X/y"',
    'rm --recursive --force $X',
    'rm -f $LOG',
    'sudo rm -rf $BUILD/out',
    'X=/tmp/x; rm -rf $X/y',
    'for c in a b; do rm -rf $S/$c; done',
    'if true; then rm -rf "${S}/$c"; fi',
    'rm -rf -- $X/y',
    'rm -rf /tmp/$c',
    'echo start\nrm -rf $S/$c\necho done',
    '/bin/rm -rf $S/x',
    // wrapper flags, backticks, nested shells, xargs
    'sudo -u root rm -rf $X',
    'sudo -E -g wheel rm -rf $X/y',
    'env -i rm -rf $X',
    'env -u HOME rm -rf "$X"/y',
    'nice -n 5 rm -rf $X',
    'echo `rm -rf $X`',
    'echo "`rm -rf $X`"',
    'x=`rm -rf $S/$c`',
    'bash -c "rm -rf $X"',
    "sh -c 'rm -rf $X/y'",
    'bash -lc "cd /tmp && rm -rf $X"',
    'eval "rm -rf $X"',
    'xargs rm -rf $X',
    'xargs -n 1 rm -f $X/a',
    'sudo bash -c "rm -rf $X"',
  ]) {
    const v = verdict(cmd);
    assert(v.deny === true && v.code === 0, `deny: ${JSON.stringify(cmd)}`);
  }
  const v = verdict('rm -rf $S/$c');
  assert(/"\$\{S:\?\}"/.test(v.reason), 'the reason names the variable in the guarded form "${S:?}"');
  assert(/nobody can answer that prompt/.test(v.reason) && /literal path/.test(v.reason), 'the reason says why and offers the literal path');
  const j = JSON.parse(v.raw);
  assert(j.hookSpecificOutput.hookEventName === 'PreToolUse', 'the deny is a PreToolUse hookSpecificOutput');
}

section('2. guarded, literal or non-rm -> payload passes through byte-identical');
{
  for (const cmd of [
    'rm -rf "${S:?}/$c"',
    'rm -rf "${S:?msg}/x"',
    'rm -rf /tmp/scratch',
    'rm file.txt',
    'rm $X',
    'grep rm file',
    'ls -la && echo hi\ngit status',
    "echo 'rm -rf $S/$c'",
    'git commit -m "docs: never rm -rf $S/$c"',
    'rm -rf ./build ./dist',
    'cat <<EOF\nrm -rf $S/x\nEOF',
    'rm -rf node_modules 2> $ERRLOG',
    'echo $S/$c',
    'rmdir $X',
    'firmware -rf $X',
    // the wrapped forms stay quiet when they are guarded or literal
    'sudo -u root rm -rf "${X:?}/y"',
    'env -i rm -rf /tmp/x',
    'echo `date`',
    'echo `rm -rf /tmp/x`',
    'bash -c "rm -rf /tmp/x"',
    "bash -c 'ls $X'",
    'bash -c "rm -rf \"${X:?}/y\""',
    'find . -name x | xargs rm -rf',
    'xargs rm -f',
    'eval "echo $X"',
  ]) {
    const p = payloadFor(cmd);
    const r = run(p);
    assert(r.out === p && r.code === 0, `pass unchanged: ${JSON.stringify(cmd)}`);
  }
}

section('3. a payload with no command to check passes through byte-identical, exit 0');
{
  for (const raw of ['{}', '[]', 'null', '{"tool_input":{}}', '{"tool_input":{"command":""}}']) {
    const r = run(raw);
    assert(r.out === raw && r.code === 0, `passes through: ${JSON.stringify(raw)}`);
  }
  const big = payloadFor('echo ' + 'x'.repeat(200000));
  const r = run(big);
  assert(r.out === big && r.code === 0, 'a 200 KB payload with no rm passes through untouched');
}

section('4. the kit wires the hook in its settings file, and the template carries the one-line rule');
{
  const j = JSON.parse(fs.readFileSync(path.join(KIT, '.claude', 'settings.json'), 'utf8'));
  const bash = (j.hooks.PreToolUse || []).filter(e => e.matcher === 'Bash');
  const cmds = bash.flatMap(e => e.hooks.map(h => h.command));
  assert(cmds.some(c => /\.claude\/hooks\/rm-guard\.sh/.test(c)), 'settings.json: PreToolUse Bash runs .claude/hooks/rm-guard.sh');
  assert(fs.existsSync(GUARD), 'rm-guard.sh sits where settings.json points');
  // The rule sits in CLAUDE.md.template; an installer may have renamed it to CLAUDE.md. Either one counts.
  const doc = ['CLAUDE.md.template', 'CLAUDE.md'].map(n => path.join(KIT, n)).find(f => fs.existsSync(f));
  assert(doc !== undefined, 'the kit holds CLAUDE.md.template or the CLAUDE.md made from it');
  assert(doc !== undefined && /"\$\{VAR:\?\}"/.test(fs.readFileSync(doc, 'utf8')), 'the template carries the one-line rule');
}

section('5. a missing node, bad JSON or a throw is never a silent pass');
{
  for (const raw of ['', 'not json at all', '{"tool_input":', '{"tool_input":{"command":42}}', '{"tool_input":{"command":["rm"]}}']) {
    const r = run(raw);
    const lines = r.err.trim().split('\n').filter(Boolean);
    assert(r.code === 2 && r.out === '' && lines.length === 1 && /rm-guard/.test(lines[0]) && /JSON|command/.test(lines[0]), `exit 2, one stderr line, nothing on stdout: ${JSON.stringify(raw)}`);
  }
  const withRm = payloadFor('rm -rf /tmp/scratch');
  const t = run(withRm, { RM_GUARD_SELFTEST_THROW: '1' });
  assert(t.code === 2 && t.out === '' && /parser/.test(t.err) && t.err.trim().split('\n').length === 1, 'a throw inside the parser exits 2 with one stderr line that says parser');
  const n = runNoNode(withRm);
  assert(n.code === 2 && n.out === '' && /node/.test(n.err) && /PATH/.test(n.err) && n.err.trim().split('\n').length === 1, 'node missing and the command holds rm: exit 2, one stderr line names node and PATH');
  const nlf = runNoNode(payloadFor('echo a\nrm -rf /tmp/x'));
  assert(nlf.code === 2, 'node missing, rm after a JSON-escaped newline: exit 2');
  const quiet = payloadFor('ls -la');
  const q = runNoNode(quiet);
  assert(q.out === quiet && q.code === 0, 'node missing and the command holds no rm: nothing to check, passes unchanged');
  const word = payloadFor('git commit -m "format and confirm"');
  const w = runNoNode(word);
  assert(w.out === word && w.code === 0, 'node missing: "format" and "confirm" are not rm');
  const ok = payloadFor('rm -rf "${S:?}/x"');
  const g = run(ok);
  assert(g.out === ok && g.code === 0 && g.err === '', 'a healthy guard on a guarded command: pass, exit 0, stderr empty');
}

section('6. a here-string or arithmetic shift does not hide the next line, and $( ) in double quotes is checked');
{
  for (const cmd of [
    'echo "$(rm -rf $S/scratch/x)"',                 // probe 11
    'OUT="$(rm -rf $S/scratch/x 2>&1)"',             // probe 12
    'cat <<< "hello"\nrm -rf $S/scratch/x',          // probe 26
    'echo $((1<<2))\nrm -rf $S/scratch/x',           // probe 27
    'cat <<<hello\nrm -rf $S/x',
    'echo $(( 1 << 2 )) && rm -rf $S/x',
    '((n = 1 << 2))\nrm -rf $S/x',
    'echo "a $(echo "b" ; rm -rf $S/x) c"',
    'echo "$(cat <<EOF\nhi\nEOF\n)"\nrm -rf $S/x',
    'echo "$(echo $(rm -rf $S/x))"',
  ]) {
    const v = verdict(cmd);
    assert(v.deny === true && v.code === 0, `deny: ${JSON.stringify(cmd)}`);
  }
  for (const cmd of [
    'echo "$(rm -rf "${S:?}/scratch/x")"',
    'OUT="$(rm -rf "${S:?}/scratch/x" 2>&1)"',
    'cat <<< "hello"\nrm -rf "${S:?}/scratch/x"',
    'echo $((1<<2))\nrm -rf "${S:?}/scratch/x"',
    'cat <<< "rm -rf $S/x"',
    'echo $((1<<2))',
    'echo "$(date)" && ls',
    'git commit -m "$(cat <<EOF\nnever rm -rf $S/x\nEOF\n)"',
    'cat <<EOF\nrm -rf $S/x\nEOF',
  ]) {
    const p = payloadFor(cmd);
    const r = run(p);
    assert(r.out === p && r.code === 0, `pass unchanged: ${JSON.stringify(cmd)}`);
  }
}

section('7. wrappers with long flags, busybox, timeout, doas, su -c, find -exec, split words and flag prefixes');
{
  for (const cmd of [
    'sudo --user root rm -rf $X',
    'sudo --user=root rm -rf $X',
    'env --unset HOME rm -rf $X',
    'busybox rm -rf $X',
    'timeout 5 rm -rf $X',
    'timeout -k 2 5 rm -rf $X',
    'doas -u root rm -rf $X',
    'su -c "rm -rf $X"',
    'find . -name x -exec rm -rf $X/y {} +',
    'find . -name x -execdir rm -rf $X/y \\;',
    'r""m -rf $X/y',
    "r''m -rf $X/y",
    'rm --recurs $X/y',
    'rm --forc $X/y',
  ]) {
    const v = verdict(cmd);
    assert(v.deny === true && v.code === 0, `deny: ${JSON.stringify(cmd)}`);
  }
  for (const cmd of [
    'sudo --user root rm -rf "${X:?}/y"',
    'timeout 5 rm -rf "${X:?}/y"',
    'timeout 5 ls $X',
    'su -c "ls $X"',
    'su - deploy',
    'find . -name x -exec rm -rf "${X:?}/y" {} +',
    'find . -name x -exec echo $X {} +',
    'find $X -name x',
    'rm --verbose $X/y',
    'rm --recurs "${X:?}/y"',
  ]) {
    const p = payloadFor(cmd);
    const r = run(p);
    assert(r.out === p && r.code === 0, `pass unchanged: ${JSON.stringify(cmd)}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
