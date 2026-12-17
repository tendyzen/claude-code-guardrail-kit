#!/usr/bin/env node
/**
 * no-ask-user-question.test.mjs - tests that the kit's settings.json stops an unattended run from
 * asking a question nobody will answer. Claude Code never auto-approves AskUserQuestion, so in a
 * run with no person at the keyboard the only fix is a deny rule: Claude then decides and goes
 * on. Reads only the kit's own .claude/settings.json. No network. Run: node no-ask-user-question.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  PASS  ${msg}`); }
  else { failed++; console.error(`  FAIL  ${msg}`); }
}
function section(name) { console.log(`\n${name}`); }

const settings = JSON.parse(fs.readFileSync(path.join(KIT, '.claude', 'settings.json'), 'utf8'));
const perms = settings.permissions || {};
const list = k => (Array.isArray(perms[k]) ? perms[k] : []);

section('1. AskUserQuestion is denied, and in no other list');
assert(list('deny').includes('AskUserQuestion'), 'permissions.deny includes AskUserQuestion');
assert(!list('allow').includes('AskUserQuestion'), 'permissions.allow does not include it');
assert(!list('ask').includes('AskUserQuestion'), 'permissions.ask does not include it');
assert(list('deny').filter(r => r === 'AskUserQuestion').length === 1, 'the deny is listed once');

section('2. the secret-read denies sit beside it');
for (const r of ['Read(**/.env)', 'Read(**/.env.*)', 'Read(**/*.key)', 'Read(**/*.pem)', 'Read(~/.ssh/**)']) {
  assert(list('deny').includes(r), `deny has ${r}`);
}

section('3. no allow rule is broader than the deny rules it must not undo');
// Broad = a bare tool name, or a tool whose argument is only wildcards, colons, dots and slashes:
// Bash, Bash(*), Bash(*:*), Read(**/*), Edit(**), *.
const isBroad = r => /^(\*+|[A-Za-z_]+(\([*:\/.\s]*\))?)$/.test(r.trim());
for (const r of list('allow')) {
  assert(!isBroad(r), `allow rule is narrow: ${r}`);
}
for (const r of ['Bash', 'Bash(*)', 'Bash(*:*)', 'Read(**/*)', 'Read(**)', 'Edit(**/*)', '*', 'Write()']) {
  assert(isBroad(r), `the check refuses the broad rule ${r}`);
}
for (const r of ['Bash(ls:*)', 'Bash(git status:*)', 'Bash(git branch)']) {
  assert(!isBroad(r), `the check accepts the narrow rule ${r}`);
}

section('4. the allow list holds read-only forms only');
assert(!list('allow').some(r => /^Bash\(git branch\b.*:\*\)$/.test(r)), 'no prefix rule on git branch (it would allow -D, -m and -f)');
assert(list('allow').filter(r => /^Bash\(git branch\b/.test(r)).every(r => /^Bash\(git branch( -a| -vv| --show-current)?\)$/.test(r)), 'each git branch rule is one exact read-only command');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
