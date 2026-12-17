#!/usr/bin/env node
/**
 * statusline.test.mjs - tests for statusline.sh, the status line. It runs the real script as a
 * child process with a fake stdin JSON, in temp folders it makes itself. No network.
 * Run: node statusline.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'statusline.sh');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-kit-')); }
function statusline(stdin, env = {}) {
  const r = spawnSync('bash', [SCRIPT], { input: typeof stdin === 'string' ? stdin : JSON.stringify(stdin), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env } });
  return { out: r.stdout, code: r.status };
}
function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=kit-test', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
}
function repo() {
  const dir = tmpDir();
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

test('shows the folder name, the branch, the context percent and the cost', () => {
  const dir = repo();
  const { out, code } = statusline({ workspace: { current_dir: dir }, context_window: { used_percentage: 42 }, cost: { total_cost_usd: 0.1834 } });
  assert.equal(code, 0);
  assert.equal(out.trim().split('\n').length, 1, 'one line');
  assert.ok(out.includes(`[${path.basename(dir)}]`), out);
  assert.ok(out.includes('branch: main'), out);
  assert.ok(out.includes('42% context'), out);
  assert.ok(out.includes('$0.18'), out);
  assert.ok(!out.includes('changed'), 'a clean tree shows no changed count');
});

test('counts changed files: modified, staged and untracked', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'new\n');
  fs.writeFileSync(path.join(dir, 'c.txt'), 'new\n');
  git(dir, 'add', 'c.txt');
  const { out } = statusline({ workspace: { current_dir: dir } });
  assert.ok(out.includes('(3 changed)'), out);
});

test('a folder that is not a git repo shows no branch part', () => {
  const dir = tmpDir();
  const { out, code } = statusline({ workspace: { current_dir: dir }, context_window: { used_percentage: 5 } });
  assert.equal(code, 0);
  assert.ok(!out.includes('branch'), out);
  assert.ok(out.includes('5% context'), out);
});

test('the bar fills one block for each 10 percent and the percent is clamped to 0-100', () => {
  const bar = pct => statusline({ context_window: { used_percentage: pct } }).out;
  assert.ok(bar(0).includes('░'.repeat(10) + ' 0% context'));
  assert.ok(bar(35).includes('███░░░░░░░ 35% context'));
  assert.ok(bar(100).includes('█'.repeat(10) + ' 100% context'));
  assert.ok(bar(250).includes('100% context'), 'over 100 is clamped');
  assert.ok(bar(-5).includes(' 0% context'), 'under 0 is clamped');
});

test('colour: green under 70, yellow from 70, red from 90; NO_COLOR gives plain text', () => {
  const colored = pct => statusline({ context_window: { used_percentage: pct } }, { NO_COLOR: '' }).out;
  assert.ok(colored(10).includes('\x1b[32m'), 'green');
  assert.ok(colored(70).includes('\x1b[33m'), 'yellow at 70');
  assert.ok(colored(89).includes('\x1b[33m'), 'yellow at 89');
  assert.ok(colored(90).includes('\x1b[31m'), 'red at 90');
  assert.ok(!statusline({ context_window: { used_percentage: 95 } }).out.includes('\x1b['), 'NO_COLOR=1 means no escape codes');
});

test('missing data leaves its part out and never prints undefined or NaN', () => {
  const { out } = statusline({});
  assert.ok(!/undefined|NaN|null/.test(out), out);
  assert.ok(!out.includes('context') && !out.includes('$'), out);
  assert.ok(out.trim().length > 0, 'still prints the folder part');
});

test('a bad or empty stdin never throws: exit 0, and the output has no stack trace', () => {
  for (const raw of ['', 'not json', '{"workspace":', 'null', '[]', '{"context_window":{"used_percentage":"x"},"cost":{"total_cost_usd":"y"}}']) {
    const { out, code } = statusline(raw);
    assert.equal(code, 0, JSON.stringify(raw));
    assert.ok(!/Error|at .*:\d+/.test(out), `${JSON.stringify(raw)} -> ${out}`);
  }
});

test('a Windows-style folder path still gives the last folder name', () => {
  const { out } = statusline({ workspace: { current_dir: 'C:\\work\\client-app' } });
  assert.ok(out.includes('[client-app]'), out);
});

test('it writes no file in the folder it runs in or in the project folder', () => {
  const dir = repo();
  const before = fs.readdirSync(dir).sort().join(',');
  const cwd = tmpDir();
  spawnSync('bash', [SCRIPT], { cwd, input: JSON.stringify({ session_id: 'abcdef12', workspace: { current_dir: dir }, context_window: { used_percentage: 3 } }), encoding: 'utf8' });
  assert.equal(fs.readdirSync(dir).sort().join(','), before);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('git status runs with --no-optional-locks, so the line never takes a lock Claude needs', () => {
  assert.ok(/--no-optional-locks[^\n]*status/.test(fs.readFileSync(SCRIPT, 'utf8')), 'the script names --no-optional-locks for status');
});

test('every git call carries --no-optional-locks for status (fake git on PATH records the arguments)', { skip: process.platform === 'win32' }, () => {
  const dir = repo();
  const bin = tmpDir();
  const log = path.join(bin, 'calls.log');
  const real = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$@" >> "${log}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
  statusline({ workspace: { current_dir: dir } }, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const st = calls.filter(c => /\bstatus\b/.test(c));
  assert.ok(st.length >= 1, `a status call happened: ${calls.join(' | ')}`);
  assert.ok(st.every(c => c.includes('--no-optional-locks')), st.join(' | '));
});

test('a control character in the folder name is dropped, and a non-text folder gets a plain fallback', () => {
  const a = statusline({ workspace: { current_dir: '/tmp/bad\nname\x1b[31m' } });
  assert.equal(a.out.trim().split('\n').length, 1, 'one line');
  assert.ok(!/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/.test(a.out.replace(/\n$/, '')), JSON.stringify(a.out));
  assert.ok(a.out.includes('badname'), a.out);
  for (const dir of [123, { x: 1 }, [1], true]) {
    const { out, code } = statusline({ workspace: { current_dir: dir } });
    assert.equal(code, 0);
    assert.ok(!/object Object|\[123\]|true\]/.test(out), `${JSON.stringify(dir)} -> ${out}`);
    assert.ok(out.trim().length > 0 && out.trim().split('\n').length === 1, out);
  }
});

test('a git status that fails shows (? changed), not a clean tree', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, '.git', 'index'), 'garbage, not an index file');
  const { out, code } = statusline({ workspace: { current_dir: dir } });
  assert.equal(code, 0);
  assert.ok(out.includes('branch: main'), out);
  assert.ok(out.includes('(? changed)'), out);
});
