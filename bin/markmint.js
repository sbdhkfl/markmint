#!/usr/bin/env node
import { readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { analyzeMarkdown, fixMarkdown, formatReport } from '../src/index.js';

const argv = process.argv.slice(2);
const command = argv[0];
const rest = argv.slice(1);

function has(name) { return rest.includes(`--${name}`); }
function flag(name, fallback) {
  const i = rest.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = rest[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
function fail(msg) { console.error(`markmint: ${msg}`); process.exit(1); }

function collect(targets) {
  const files = [];
  for (const target of targets) {
    const st = statSync(target);
    if (st.isDirectory()) {
      for (const name of readdirSync(target)) {
        const p = join(target, name);
        const s = statSync(p);
        if (s.isDirectory()) files.push(...collect([p]));
        else if (['.md', '.markdown', '.mdx'].includes(extname(name).toLowerCase())) files.push(p);
      }
    } else files.push(target);
  }
  return files;
}

function usage() {
  console.log(`markmint — audit and repair LLM-ready Markdown

Usage:
  markmint check <file|dir>... [--max-tokens N] [--fail-on error|warning] [--json]
  markmint fix <file> [--write] [--check]

Examples:
  markmint check docs/ --max-tokens 8000
  markmint fix README.md --write
  markmint check report.md --json --fail-on warning
`);
}

if (!command || command === 'help' || command === '--help' || command === '-h') {
  usage();
  process.exit(0);
}

if (command === 'check') {
  const valueFlags = new Set(['--fail-on', '--max-tokens']);
  const positionals = rest.filter((arg, i) => !arg.startsWith('--') && !valueFlags.has(rest[i - 1]));
  const files = collect(positionals);
  if (files.length === 0) fail('check requires at least one Markdown file or directory');
  const maxRaw = flag('max-tokens');
  const maxTokens = maxRaw === undefined ? undefined : Number(maxRaw);
  if (maxTokens !== undefined && (!Number.isFinite(maxTokens) || maxTokens <= 0)) fail('--max-tokens expects a positive number');
  const failOn = flag('fail-on', 'error');
  if (!['error', 'warning', 'never'].includes(failOn)) fail('--fail-on expects error, warning, or never');
  const reports = [];
  let exitCode = 0;
  for (const file of files) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (e) { fail(`cannot read ${file}: ${e.message}`); }
    let report;
    try { report = analyzeMarkdown(text, { maxTokens }); } catch (e) { fail(`${file}: ${e.message}`); }
    reports.push({ file, report });
    if (failOn === 'error' && report.counts.errors > 0) exitCode = 1;
    if (failOn === 'warning' && (report.counts.errors > 0 || report.counts.warnings > 0)) exitCode = 1;
  }
  if (has('json')) {
    console.log(JSON.stringify(reports.length === 1 ? { file: reports[0].file, ...reports[0].report } : { files: reports }, null, 2));
  } else {
    for (const { file, report } of reports) console.log(formatReport(report, file));
  }
  process.exit(exitCode);
}

if (command === 'fix') {
  const files = collect(rest.filter((arg) => !arg.startsWith('--')));
  if (files.length === 0) fail('fix requires a Markdown file');
  const write = has('write');
  if (files.length > 1 && !write) fail('fixing multiple files requires --write');
  let changedAny = false;
  for (const file of files) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (e) { fail(`cannot read ${file}: ${e.message}`); }
    const fixed = fixMarkdown(text);
    const changed = fixed !== text.replace(/\r\n?/g, '\n');
    if (changed) changedAny = true;
    if (write) {
      if (changed) writeFileSync(file, fixed, 'utf8');
      console.log(`${changed ? 'fixed' : 'clean'} ${file}`);
    } else {
      process.stdout.write(fixed);
    }
  }
  if (has('check')) process.exit(changedAny ? 1 : 0);
  process.exit(0);
}

fail(`unknown command "${command}". Run "markmint --help".`);
