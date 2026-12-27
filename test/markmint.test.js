import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { estimateTokens, analyzeMarkdown, fixMarkdown, splitTableRow } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', 'bin', 'markmint.js');

const CLEAN = `# Title

Some *intro* text with a [link](https://example.com) and ![diagram](img.png).

## Table

| Name | Value |
| --- | --- |
| alpha | 1 |
| beta | 2 |

## Code

\`\`\`js
const x = "* not a bullet";
\`\`\`

- one
- two
`;

test('token estimate and clean document analysis', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('a'.repeat(400)), 100);
  const r = analyzeMarkdown(CLEAN);
  assert.equal(r.counts.errors, 0);
  assert.equal(r.counts.warnings, 0);
  assert.equal(r.counts.tables, 1);
  assert.equal(r.counts.codeBlocks, 1);
  assert.equal(r.counts.links, 1);
  assert.equal(r.counts.images, 1);
  assert.equal(r.headings.length, 3);
  assert.equal(r.score, 100);
  assert.equal(r.issues.length, 0);
});

test('detects heading jumps, duplicates, missing H1 and heading spacing', () => {
  const r = analyzeMarkdown('## Intro\n\n#### Deep\n\n## Intro\n');
  const rules = r.issues.map((i) => i.rule);
  assert.ok(rules.includes('heading-jump'));
  assert.ok(rules.includes('duplicate-heading'));
  assert.ok(rules.includes('no-h1'));
  assert.equal(r.issues.find((i) => i.rule === 'heading-jump').line, 3);
  const tight = analyzeMarkdown('#Tight\n');
  assert.ok(tight.issues.some((i) => i.rule === 'heading-space'));
  assert.ok(!tight.issues.some((i) => i.rule === 'no-h1'));
});

test('detects unbalanced code fences and ignores markdown inside code', () => {
  const r = analyzeMarkdown('# Hi\n\n```js\n## not a heading\n| not | table |\n');
  const rules = r.issues.map((i) => i.rule);
  assert.ok(rules.includes('unbalanced-fence'));
  assert.ok(!rules.includes('heading-jump'));
  assert.equal(r.headings.length, 1);
});

test('detects broken tables with column mismatch and missing separator', () => {
  const r = analyzeMarkdown('# T\n\n| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n\n| X | Y |\n| 1 | 2 |\n');
  const cols = r.issues.filter((i) => i.rule === 'table-columns');
  const seps = r.issues.filter((i) => i.rule === 'table-missing-separator');
  assert.equal(cols.length, 1);
  assert.equal(cols[0].line, 5);
  assert.equal(seps.length, 1);
  assert.equal(seps[0].line, 8);
});

test('splitTableRow respects escaped pipes', () => {
  assert.deepEqual(splitTableRow('| a \\| b | c |'), ['a \\| b', 'c']);
  assert.deepEqual(splitTableRow('a | b'), ['a', 'b']);
});

test('detects link, image and formatting smells', () => {
  const md = '# X\n\n![](pic.png) [](https://x.test) [ok]() [ref][missing]\n\n<div>html</div>   \n\n\n\n' + 'word '.repeat(60) + '\n';
  const r = analyzeMarkdown(md);
  const rules = new Set(r.issues.map((i) => i.rule));
  for (const rule of ['image-missing-alt', 'empty-link', 'broken-link-ref', 'raw-html', 'trailing-spaces', 'multiple-blank-lines', 'long-line']) {
    assert.ok(rules.has(rule), `missing rule ${rule}`);
  }
});

test('reference links with definitions are accepted', () => {
  const r = analyzeMarkdown('# X\n\nSee [docs][d].\n\n[d]: https://example.com\n');
  assert.ok(!r.issues.some((i) => i.rule === 'broken-link-ref'));
});

test('respects maxTokens budget', () => {
  const md = '# X\n\n' + 'hello world '.repeat(100);
  const r = analyzeMarkdown(md, { maxTokens: 50 });
  assert.ok(r.issues.some((i) => i.rule === 'token-budget' && i.severity === 'error'));
  assert.ok(analyzeMarkdown('# X', { maxTokens: 50 }).issues.length === 0);
  assert.throws(() => analyzeMarkdown('# X', { maxTokens: 0 }), /positive/);
});

test('fixMarkdown repairs tables, fences, bullets, headings and blank lines', () => {
  const broken = '#Title\n\n\n\n| A | B |\n| 1 | 2 | 3 |\n| only |\n\n* item\n+ other\n\n```js\n## keep me\n* not a bullet\n';
  const fixed = fixMarkdown(broken);
  const r = analyzeMarkdown(fixed);
  assert.ok(!r.issues.some((i) => ['unbalanced-fence', 'table-columns', 'table-missing-separator', 'heading-space', 'multiple-blank-lines'].includes(i.rule)));
  assert.match(fixed, /^# Title/);
  assert.match(fixed, /\| A \| B \|\n\| --- \| --- \|\n\| 1 \| 2 \|\n\| only \|  \|/);
  assert.match(fixed, /- item\n- other/);
  assert.match(fixed, /## keep me\n\* not a bullet/);
  assert.ok(fixed.endsWith('\n'));
  assert.ok(fixed.endsWith('```\n'));
});

test('fixMarkdown is idempotent and leaves clean files unchanged', () => {
  assert.equal(fixMarkdown(CLEAN), CLEAN);
  const once = fixMarkdown('#X\n\n| a | b |\n| 1 |\n');
  assert.equal(fixMarkdown(once), once);
});

test('fixMarkdown preserves table alignment separators', () => {
  const fixed = fixMarkdown('# T\n\n| Left | Right |\n| :--- | ---: |\n| a | b |\n');
  assert.match(fixed, /\| :--- \| ---: \|/);
});

test('CLI check reports JSON and honors --fail-on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'markmint-'));
  try {
    const good = join(dir, 'good.md');
    const bad = join(dir, 'bad.md');
    writeFileSync(good, CLEAN);
    writeFileSync(bad, '# X\n\n| a | b |\n| 1 | 2 | 3 |\n');
    const ok = spawnSync(process.execPath, [cli, 'check', good, '--json'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).counts.errors, 0);
    const fail = spawnSync(process.execPath, [cli, 'check', bad], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    assert.match(fail.stdout, /table-columns/);
    const json = spawnSync(process.execPath, [cli, 'check', bad, '--json'], { encoding: 'utf8' });
    assert.equal(json.status, 1);
    assert.equal(JSON.parse(json.stdout).counts.errors, 2);
    const warnFile = join(dir, 'warn.md');
    writeFileSync(warnFile, '# X\n\n![](pic.png)\n');
    const warnOnly = spawnSync(process.execPath, [cli, 'check', warnFile, '--fail-on', 'warning'], { encoding: 'utf8' });
    assert.equal(warnOnly.status, 1);
    const never = spawnSync(process.execPath, [cli, 'check', bad, '--fail-on', 'never'], { encoding: 'utf8' });
    assert.equal(never.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI fix --write and --check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'markmint-'));
  try {
    const file = join(dir, 'doc.md');
    writeFileSync(file, '#Title\n\n| a | b |\n| 1 |\n');
    const dry = spawnSync(process.execPath, [cli, 'fix', file, '--check'], { encoding: 'utf8' });
    assert.equal(dry.status, 1);
    assert.match(dry.stdout, /^# Title/);
    const run = spawnSync(process.execPath, [cli, 'fix', file, '--write'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /fixed/);
    const after = readFileSync(file, 'utf8');
    assert.match(after, /^# Title/);
    const second = spawnSync(process.execPath, [cli, 'fix', file, '--check'], { encoding: 'utf8' });
    assert.equal(second.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
