#!/usr/bin/env node
/**
 * kit.test.mjs - the client-side check of the kit. Run it from the repo root where the kit is
 * installed: node kit.test.mjs
 * It proves three things:
 *   1. the three hook tests pass;
 *   2. the settings file wires each hook to a file that exists;
 *   3. the kit installs into a repo that already has its own README, package.json and test,
 *      and the verify step passes there without touching the client's files.
 * It reads only the kit's own named files, by paths relative to this file. It never walks or
 * copies the folder it sits in (in a client repo that folder is the client's whole repo), and it
 * never runs a test that is not the kit's. A file it cannot read is a failed case, never a pass.
 * It uses no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const KIT = path.dirname(fileURLToPath(import.meta.url));
const NESTED = process.env.KIT_NESTED === '1'; // set by the install case, so it does not run itself again

const HOOK_TESTS = [
  '.claude/hooks/rm-guard.test.mjs',
  '.claude/hooks/statusline.test.mjs',
  '.claude/hooks/no-ask-user-question.test.mjs',
];
// The files INSTALL.md says to copy into the client repo.
// The template may have been saved as CLAUDE.md after install; either name counts (see INSTALL.md step 2).
const TEMPLATE = ['CLAUDE.md.template', 'CLAUDE.md'].find(n => fs.existsSync(path.join(KIT, n))) || 'CLAUDE.md.template';
const INSTALLED = ['.claude/settings.json', '.claude/hooks/rm-guard.sh', '.claude/hooks/statusline.sh', ...HOOK_TESTS, TEMPLATE, 'kit.test.mjs'];

function runTest(file, cwd, env = process.env) {
  const r = spawnSync(process.execPath, [file], { cwd, encoding: 'utf8', timeout: 300000, env });
  return { code: r.status, text: `${(r.stdout || '').slice(-1500)}\n${(r.stderr || '').slice(-1500)}` };
}

test('the three hook tests pass', { skip: NESTED }, () => {
  for (const t of HOOK_TESTS) {
    const r = runTest(path.join(KIT, t), KIT);
    assert.equal(r.code, 0, `${t} passes\n${r.text}`);
  }
});

test('the settings file wires each hook to a file that exists in the kit', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(KIT, '.claude', 'settings.json'), 'utf8'));
  const commands = [];
  if (settings.statusLine) commands.push(settings.statusLine.command);
  for (const entries of Object.values(settings.hooks || {})) {
    for (const e of entries) for (const h of e.hooks || []) commands.push(h.command);
  }
  const bash = ((settings.hooks || {}).PreToolUse || []).filter(e => e.matcher === 'Bash').flatMap(e => e.hooks.map(h => h.command));
  assert.ok(bash.some(c => /\.claude\/hooks\/rm-guard\.sh/.test(c)), 'PreToolUse Bash runs rm-guard.sh');
  assert.ok(settings.statusLine && /\.claude\/hooks\/statusline\.sh/.test(settings.statusLine.command), 'statusLine runs statusline.sh');
  assert.ok(commands.length >= 2, 'at least the two hooks are wired');
  for (const c of commands) {
    const refs = c.match(/\.claude\/hooks\/[A-Za-z0-9._-]+/g) || [];
    assert.ok(refs.length >= 1, `command names a kit hook: ${c}`);
    for (const r of refs) assert.ok(fs.existsSync(path.join(KIT, r)), `wired file exists in the kit: ${r}`);
  }
});

test('installed into a repo that already has a README, package.json and its own test, the verify step passes and the README is unchanged', { skip: NESTED }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guardrail-kit-client-'));
  try {
    const repo = path.join(tmp, 'client');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    spawnSync('git', ['-C', repo, 'init', '-q'], { encoding: 'utf8' });
    const readme = '# Client app\n\nThe client\'s own words.\n';
    fs.writeFileSync(path.join(repo, 'README.md'), readme);
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'client-app', repository: 'https://example.com/client/client-app' }));
    fs.writeFileSync(path.join(repo, 'src', 'app.test.mjs'), "import fs from 'node:fs'; fs.writeFileSync('client-test-ran', 'x'); process.exit(1);\n");
    for (const f of INSTALLED) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.copyFileSync(path.join(KIT, f), path.join(repo, f));
    }
    // The verify lines of INSTALL.md, run from the client repo root.
    for (const t of [...HOOK_TESTS, 'kit.test.mjs']) {
      const r = runTest(t, repo, { ...process.env, KIT_NESTED: '1' });
      assert.equal(r.code, 0, `${t} passes in the client repo\n${r.text}`);
    }
    assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), readme, 'the client README is unchanged');
    assert.ok(!fs.existsSync(path.join(repo, 'client-test-ran')), 'the kit never ran the client test');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
