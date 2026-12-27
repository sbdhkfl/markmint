/**
 * MarkMint — audit and repair Markdown that was converted for LLM ingestion.
 *
 * Markdown produced by converters (docx/pdf/html -> md) frequently drifts:
 * broken tables, unbalanced fences, skipped heading levels, trailing noise and
 * runaway token counts. MarkMint finds those defects and safely fixes the
 * mechanical ones while leaving code blocks untouched.
 */

export function estimateTokens(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (text.length === 0) return 0;
  // ~4 characters per token is the standard English/code approximation.
  return Math.max(1, Math.ceil(text.length / 4));
}

function isFence(line) {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  if (m[1][0] === '`' && m[2].includes('`')) return null;
  return { char: m[1][0], len: m[1].length, info: m[2].trim() };
}

export function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}

function isTableRow(line) {
  const t = line.trim();
  return t.length > 0 && t.startsWith('|') && t.endsWith('|');
}

function isSeparatorRow(line, cols) {
  if (!isTableRow(line)) return false;
  const cells = splitTableRow(line);
  if (cols !== undefined && cells.length !== cols) return false;
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function stripInlineCode(line) {
  return line.replace(/`+[^`]*`+/g, (m) => ' '.repeat(m.length));
}

/**
 * Analyze Markdown and return issues plus a structural summary.
 */
export function analyzeMarkdown(text, { maxTokens } = {}) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const issues = [];
  const headings = [];
  const seenHeadings = new Map();
  const linkDefs = new Set();
  const refUses = [];
  let fence = null;
  let fenceStart = 0;
  let tableCount = 0;
  let codeBlocks = 0;
  let images = 0;
  let links = 0;
  const add = (severity, rule, line, message) => issues.push({ severity, rule, line, message });

  // Pass 1: definitions, fences and structural defects.
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const f = isFence(raw);
    if (fence) {
      if (f && f.char === fence.char && f.len >= fence.len && raw.slice(raw.indexOf(f.char.repeat(f.len)) + f.len).trim() === '') {
        fence = null;
      }
      continue;
    }
    if (f) {
      fence = f;
      fenceStart = i + 1;
      codeBlocks += 1;
      continue;
    }
    const def = /^ {0,3}\[([^\]]+)\]:\s+\S+/.exec(raw);
    if (def) linkDefs.add(def[1].trim().toLowerCase());

    const heading = /^(#{1,6})(\s+|$)(.*)$/.exec(raw);
    const tightHeading = !heading && /^(#{1,6})([^#\s].*)$/.exec(raw);
    if (heading || tightHeading) {
      const h = heading || tightHeading;
      const level = h[1].length;
      const textContent = (h[3] ?? h[2] ?? '').replace(/\s+#+\s*$/, '').trim();
      headings.push({ level, text: textContent, line: i + 1 });
      const key = textContent.toLowerCase();
      if (textContent) {
        if (seenHeadings.has(key)) {
          add('warning', 'duplicate-heading', i + 1, `Duplicate heading "${textContent}" (first on line ${seenHeadings.get(key)})`);
        } else {
          seenHeadings.set(key, i + 1);
        }
      }
      if (!heading) add('warning', 'heading-space', i + 1, 'Missing space after heading marker');
      if (i > 0 && raw.length > 0) {
        const prev = headings[headings.length - 2];
        if (prev && level > prev.level + 1) {
          add('warning', 'heading-jump', i + 1, `Heading level jumps from H${prev.level} to H${level}`);
        }
      }
      continue;
    }

    // Table runs
    if (isTableRow(raw)) {
      const start = i;
      while (i < lines.length && isTableRow(lines[i])) i++;
      const block = lines.slice(start, i);
      i -= 1;
      tableCount += 1;
      const header = splitTableRow(block[0]);
      if (block.length < 2 || !isSeparatorRow(block[1], header.length)) {
        add('error', 'table-missing-separator', start + 2, 'Table header is not followed by a valid separator row');
      }
      for (let r = 1; r < block.length; r++) {
        if (r === 1 && isSeparatorRow(block[r], header.length)) continue;
        const cells = splitTableRow(block[r]);
        if (cells.length !== header.length) {
          add('error', 'table-columns', start + r + 1, `Table row has ${cells.length} columns, expected ${header.length}`);
        }
      }
      continue;
    }

    const visible = stripInlineCode(raw);
    if (/<\/?[a-zA-Z][^>]*>/.test(visible)) {
      add('info', 'raw-html', i + 1, 'Raw HTML tag found; may not survive Markdown-only pipelines');
    }
    if (/!\[\s*\]\([^)]+\)/.test(visible)) {
      images += 1;
      add('warning', 'image-missing-alt', i + 1, 'Image has empty alt text');
    } else {
      images += (visible.match(/!\[[^\]]*\]\([^)]*\)/g) || []).length;
    }
    const linkRe = /\[([^\]]*)\]\(([^)]*)\)/g;
    let lm;
    while ((lm = linkRe.exec(visible)) !== null) {
      if (!visible.slice(0, lm.index).match(/!$/)) {
        links += 1;
        if (lm[1].trim() === '' || lm[2].trim() === '') {
          add('warning', 'empty-link', i + 1, 'Link has empty text or empty target');
        }
      }
    }
    const refRe = /\[([^\]]+)\]\[([^\]]*)\]/g;
    let rm;
    while ((rm = refRe.exec(visible)) !== null) {
      refUses.push({ id: (rm[2] || rm[1]).trim().toLowerCase(), line: i + 1 });
      links += 1;
    }
    if (/[ \t]+$/.test(raw)) add('info', 'trailing-spaces', i + 1, 'Trailing whitespace');
    if (raw.length > 200) add('info', 'long-line', i + 1, `Line is ${raw.length} characters long`);
    if (raw === '' && i > 0 && lines[i - 1] === '') {
      add('info', 'multiple-blank-lines', i + 1, 'Multiple consecutive blank lines');
    }
  }

  if (fence) {
    add('error', 'unbalanced-fence', fenceStart, `Code fence opened with "${fence.char.repeat(fence.len)}" is never closed`);
  }
  for (const use of refUses) {
    if (!linkDefs.has(use.id)) add('warning', 'broken-link-ref', use.line, `Reference link [${use.id}] has no definition`);
  }
  if (headings.length > 0 && !headings.some((h) => h.level === 1)) {
    add('warning', 'no-h1', headings[0].line, 'Document has headings but no H1 title');
  }
  if (headings.length === 0 && normalized.trim().length > 0) {
    add('warning', 'no-h1', 1, 'Document has no H1 title');
  }
  const tokens = estimateTokens(normalized);
  if (maxTokens !== undefined) {
    if (!Number.isFinite(maxTokens) || maxTokens <= 0) throw new Error('maxTokens must be a positive number');
    if (tokens > maxTokens) {
      add('error', 'token-budget', 1, `Document is ~${tokens} tokens, over the ${maxTokens} token budget`);
    }
  }

  issues.sort((a, b) => a.line - b.line);
  const errors = issues.filter((x) => x.severity === 'error').length;
  const warnings = issues.filter((x) => x.severity === 'warning').length;
  const infos = issues.filter((x) => x.severity === 'info').length;
  const score = Math.max(0, Math.min(100, 100 - errors * 15 - warnings * 5 - infos * 1));
  const words = normalized.trim() ? normalized.trim().split(/\s+/).length : 0;
  return {
    tokens,
    words,
    lines: normalized.length ? normalized.replace(/\n$/, '').split('\n').length : 0,
    headings,
    counts: { errors, warnings, infos, tables: tableCount, codeBlocks, links, images },
    score,
    issues,
  };
}

/**
 * Apply safe, mechanical Markdown repairs. Code block contents are not altered.
 */
export function fixMarkdown(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const input = text.replace(/\r\n?/g, '\n');
  const lines = input.split('\n');
  const out = [];
  let fence = null;
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const f = isFence(raw);
    if (fence) {
      out.push(raw);
      if (f && f.char === fence.char && f.len >= fence.len && raw.slice(raw.indexOf(f.char.repeat(f.len)) + f.len).trim() === '') {
        fence = null;
      }
      i++;
      continue;
    }
    if (f) {
      fence = f;
      out.push(raw.replace(/[ \t]+$/, ''));
      i++;
      continue;
    }
    if (isTableRow(raw)) {
      const start = i;
      while (i < lines.length && isTableRow(lines[i])) i++;
      const block = lines.slice(start, i);
      const header = splitTableRow(block[0]);
      const cols = header.length;
      const sep = block.length > 1 && isSeparatorRow(block[1], cols) ? splitTableRow(block[1]) : null;
      out.push('| ' + header.join(' | ') + ' |');
      out.push('| ' + (sep || Array(cols).fill('---')).join(' | ') + ' |');
      for (let r = sep ? 2 : 1; r < block.length; r++) {
        const cells = splitTableRow(block[r]).slice(0, cols);
        while (cells.length < cols) cells.push('');
        out.push('| ' + cells.join(' | ') + ' |');
      }
      continue;
    }
    let line = raw.replace(/[ \t]+$/, '');
    const tight = /^(#{1,6})([^#\s].*)$/.exec(line);
    if (tight) line = `${tight[1]} ${tight[2]}`;
    if (/^\s*[*+]\s+/.test(line)) line = line.replace(/^(\s*)[*+]\s+/, '$1- ');
    out.push(line);
    i++;
  }
  if (fence) out.push(fence.char.repeat(fence.len));

  // Collapse runs of blank lines to at most one.
  const collapsed = [];
  for (const line of out) {
    if (line === '' && collapsed.length && collapsed[collapsed.length - 1] === '') continue;
    collapsed.push(line);
  }
  let result = collapsed.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
  return result.length ? result + '\n' : '';
}

export function formatReport(report, file = '<stdin>') {
  const lines = [];
  lines.push(`${file}: score ${report.score}/100 · ~${report.tokens} tokens · ${report.counts.errors} errors, ${report.counts.warnings} warnings, ${report.counts.infos} info`);
  for (const issue of report.issues) {
    lines.push(`  ${String(issue.line).padStart(4)}  ${issue.severity.toUpperCase().padEnd(7)} ${issue.rule}: ${issue.message}`);
  }
  if (report.issues.length === 0) lines.push('  no issues found');
  return lines.join('\n');
}
