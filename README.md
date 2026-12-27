# MarkMint

**markitdown turns files into Markdown. MarkMint makes that Markdown worth feeding to an LLM.** A zero-dependency auditor and auto-fixer for LLM-ready Markdown: 15 rules, token-budget checks, table repair and an idempotent `fix` command.

[![CI](https://github.com/sbdhkfl/markmint/actions/workflows/ci.yml/badge.svg)](https://github.com/sbdhkfl/markmint/actions/workflows/ci.yml)
[![Pages](https://github.com/sbdhkfl/markmint/actions/workflows/pages.yml/badge.svg)](https://github.com/sbdhkfl/markmint/actions/workflows/pages.yml)
[![Live demo](https://img.shields.io/badge/demo-live-ef4444)](https://sbdhkfl.github.io/markmint/)

> Part of the **Mag 7 series** — one improved or goal-aligned open-source project per Magnificent Seven company.

---

## Why this exists (Mag 7 analysis: Microsoft)

Microsoft's most-watched open-source repos serve **developer productivity** and **AI-ready content pipelines**:

| Repository | Stars | What it is | Microsoft's goal it serves |
| --- | ---: | --- | --- |
| [`microsoft/markitdown`](https://github.com/microsoft/markitdown) | ~204.8k | Python converter: PDFs, Office, HTML, images → Markdown for LLMs | Content prep for LLM pipelines |
| [`microsoft/vscode`](https://github.com/microsoft/vscode) | ~194.8k | Code editor | Developer productivity |
| [`microsoft/generative-ai-for-beginners`](https://github.com/microsoft/generative-ai-for-beginners) | ~126.1k | 21-lesson GenAI course | AI developer education |
| [`microsoft/TypeScript`](https://github.com/microsoft/TypeScript) | ~112.2k | Typed JS | Developer tooling |

**The gap:** `markitdown` converts *anything* to Markdown — but conversion is lossy in ways that hurt RAG and LLM context: tables with mismatched columns, headings that skip levels (`##` → `####`), images without `alt` text, broken link refs, unclosed code fences, headings jammed onto the `#`, giant lines and unmeasured token size. There is no small tool that **validates and repairs** the Markdown *after* conversion. MarkMint is the missing quality gate — run it in CI or right after `markitdown`.

## What it does

- **15 lint rules** across errors, warnings and infos: `duplicate-heading`, `heading-space`, `heading-jump`, `table-missing-separator`, `table-columns`, `raw-html`, `image-missing-alt`, `empty-link`, `trailing-spaces`, `long-line`, `multiple-blank-lines`, `unbalanced-fence`, `broken-link-ref`, `no-h1`, `token-budget`
- **`check`** — files or directories, token budget via `--max-tokens`, severity threshold via `--fail-on error|warning|never`, `--json` for CI, per-file scores
- **`fix`** — repairs tables (adds/pads separator rows, normalizes column counts, preserves alignment), inserts missing space after `#`, normalizes `*`/`+` bullets to `-`, closes unbalanced fences, collapses multiple blank lines. Code blocks are left untouched, and fixing is **idempotent**
- **Token estimate** — `ceil(chars / 4)` with no tokenizer download, so it works offline in CI
- **Browser editor** — paste Markdown, see score + issues, switch to the fixed output: <https://sbdhkfl.github.io/markmint/>

## Quick start

```bash
git clone https://github.com/sbdhkfl/markmint
cd markmint

node bin/markmint.js check docs/ --max-tokens 8000
node bin/markmint.js fix README.md --write
node bin/markmint.js fix README.md --check     # exit 1 if changes are needed
node bin/markmint.js check report.md --json --fail-on warning
```

Exit codes: `0` clean, `1` threshold exceeded (or `fix --check` found changes), `2` usage/read error.

Example output:

```
README.md   score 86   tokens ~4120
  WARN  table-columns       line 18: table row has 4 cells, header has 3
  WARN  heading-jump        line 42: heading jumps from H2 to H4
  INFO  long-line           line 77: line is 412 chars
```

## Library

```js
import { analyzeMarkdown, fixMarkdown, formatReport, estimateTokens } from 'markmint';

const report = analyzeMarkdown(markdown, { maxTokens: 8000 });
console.log(report.score, report.issues, report.tokens);
const { fixed } = fixMarkdown(markdown);
```

Exports: `estimateTokens`, `splitTableRow`, `analyzeMarkdown`, `fixMarkdown`, `formatReport`.

## How it compares

| | MarkMint | `markitdown` | generic markdownlint |
| --- | --- | --- | --- |
| Purpose | Audit + repair for LLM ingestion | Convert files → Markdown | Style lint for humans |
| Auto-fix tables / fences / headings | ✅ | ❌ | partial |
| Token budget check | ✅ | ❌ | ❌ |
| Image `alt` / link-ref checks | ✅ | ❌ | partial |
| Code-block-safe fixes, idempotent | ✅ | n/a | varies |
| Language / deps | Node ≥20, 0 deps | Python + many | Node + plugins |
| Browser demo | ✅ | ❌ | ❌ |

MarkMint is a **companion** to markitdown, not a replacement: convert first, then `markmint check` / `markmint fix` the output before chunking.

## Tests

```bash
npm test
# 13 tests passing (node:test)
```

Tests cover every lint rule's triggers and edge cases, table repair preserving alignment, code-fence protection, fix idempotence, score/token accounting, CLI exit codes and `--json` output.

## Honest limitations

- Token counts are estimates (`chars / 4`), not BPE-accurate. They are designed for budgets and relative comparisons, not billing.
- `fixMarkdown` is intentionally conservative: it fixes structural/mechanical issues (tables, fences, heading space, bullet markers, blank lines) and reports content issues (alt text, broken refs, raw HTML, long lines) without inventing content.
- Broken-link-ref detection checks `[text][ref]` against `[ref]: url` definitions case-insensitively and ignores code blocks/inline code; it does not resolve URLs over the network.
- HTML/PDF conversion itself is out of scope — use `markitdown` or another converter first.

## License

MIT © 2026 sbdhkfl. Not affiliated with Microsoft. "Microsoft" and "MarkItDown" are trademarks of their respective owners.
