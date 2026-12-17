#!/usr/bin/env bash
# statusline.sh - Claude Code status line. What it does: it prints one line under the prompt with
# the project folder, the git branch with a count of changed files, a context-window bar with
# its percent, and the session cost. Claude Code sends session data as JSON on stdin and shows
# the first line this script prints.
#
# Example: [project] | branch: main (3 changed) | ████░░░░░░ 42% context | $0.18
#
# The bar is green below 70%, yellow from 70%, red from 90%. Set NO_COLOR=1 for plain text.
# A part with no data (not a git folder, no cost yet) is left out. If `git status` fails or takes
# longer than 2 seconds, the count shows as "(? changed)", not as a clean tree. The script only
# reads stdin and runs `git branch` and `git --no-optional-locks status`, which takes no lock a
# running Claude git command needs; it writes no file, makes no network call, and always exits 0.
set -u

payload="$(cat)"

read -r -d '' JS <<'JS'
const { execFileSync } = require('child_process');
let d = '';
process.stdin.on('data', c => d += c);
process.stdin.on('end', () => {
  let data = {};
  try { data = JSON.parse(d) || {}; } catch (e) { data = {}; }
  try {
    const text = v => (typeof v === 'string' && v !== '' ? v : null);
    const dir = text(data.workspace && data.workspace.current_dir) || text(data.cwd) || process.cwd();
    const name = (dir.replace(/\\/g, '/').split('/').filter(Boolean).pop() || dir).replace(/[\x00-\x1f\x7f]/g, '');
    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
    const git = args => execFileSync('git', ['-C', String(dir), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });

    let branch = '', changed = 0;
    try { branch = git(['branch', '--show-current']).trim(); } catch (e) { /* not a git folder */ }
    if (branch) {
      try { changed = git(['--no-optional-locks', 'status', '--porcelain']).split('\n').filter(Boolean).length; } catch (e) { changed = '?'; }
    }

    const used = num(data.context_window && data.context_window.used_percentage);
    const cost = num(data.cost && data.cost.total_cost_usd);
    const plain = process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '';
    const paint = (code, s) => (plain ? s : `\x1b[${code}m${s}\x1b[0m`);

    const parts = [paint('36', `[${name}]`)];
    if (branch) parts.push(`branch: ${branch.replace(/[\x00-\x1f\x7f]/g, '')}` + (changed ? ` (${changed} changed)` : ''));
    if (used !== null) {
      const pct = Math.max(0, Math.min(100, Math.round(used)));
      const filled = Math.floor(pct / 10);
      const color = pct >= 90 ? '31' : pct >= 70 ? '33' : '32';
      parts.push(paint(color, '█'.repeat(filled) + '░'.repeat(10 - filled)) + ` ${pct}% context`);
    }
    if (cost !== null) parts.push('$' + cost.toFixed(2));
    process.stdout.write(parts.join(' | ') + '\n');
  } catch (e) { /* a status line must never break the session */ }
});
JS

printf '%s' "$payload" | node -e "$JS" 2>/dev/null
exit 0
