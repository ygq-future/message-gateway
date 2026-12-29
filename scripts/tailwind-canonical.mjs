#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CSS_ENTRY = path.join(ROOT_DIR, 'apps', 'console', 'src', 'index.css');
const SCAN_ROOTS = [
  path.join(ROOT_DIR, 'apps', 'console', 'src'),
  path.join(ROOT_DIR, 'packages', 'ui', 'src'),
];

import { parseSync } from 'oxc-parser';

const req = createRequire(path.join(ROOT_DIR, 'package.json'));
const tailwindcss = req('tailwindcss');

function resolveStylesheet(id, base) {
  if (id.startsWith('.')) return path.resolve(base, id);
  if (id === 'tailwindcss') return req.resolve('tailwindcss/index.css');
  try {
    return req.resolve(id, { paths: [base, ROOT_DIR] });
  } catch {
    let dir = base;
    for (;;) {
      const pkgPath = path.join(dir, 'node_modules', id, 'package.json');
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        const rel =
          pkg.style ?? pkg.exports?.['.']?.style ?? pkg.exports?.['.']?.default ?? pkg.main;
        if (typeof rel === 'string') return path.resolve(path.dirname(pkgPath), rel);
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    throw new Error(`Unable to resolve Tailwind stylesheet "${id}" from ${base}`);
  }
}

function collectSourceFiles(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'out' || entry === '.git') continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'dictionaries' && full.includes(`${path.sep}i18n${path.sep}`)) continue;
      collectSourceFiles(full, out);
    } else if (/\.(tsx|ts|css)$/.test(entry)) {
      out.push(full);
    }
  }
}

function isCandidateToken(token) {
  if (token.length === 0 || token.length > 120) return false;
  if (/^[a-z]+$/.test(token)) return false;
  if (
    !token.includes('[') &&
    (token.includes('.') || token.startsWith('/') || token.includes('://'))
  ) {
    return false;
  }
  return true;
}

function findNonCanonical(ds, tokens) {
  const unique = [...new Set(tokens.filter(isCandidateToken))];
  const valid = unique.filter((candidate) => {
    try {
      return ds.candidatesToCss([candidate])[0] !== null;
    } catch {
      return false;
    }
  });
  if (valid.length === 0) return [];
  const canonical = ds.canonicalizeCandidates(valid, { rem: 16 });
  const issues = [];
  for (let i = 0; i < valid.length; i += 1) {
    if (canonical[i] && canonical[i] !== valid[i]) {
      issues.push({ from: valid[i], to: canonical[i] });
    }
  }
  return issues;
}

function computeLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function getLineAndCharacter(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: offset - lineStarts[lo] };
}

function scanTypeScriptFile(ds, filePath, relPath, findings) {
  const source = readFileSync(filePath, 'utf8');
  const { program } = parseSync(filePath, source);
  let lineStarts;

  function checkLiteral(text, start) {
    const issues = findNonCanonical(ds, text.split(/\s+/));
    if (issues.length === 0) return;
    lineStarts ??= computeLineStarts(source);
    for (const issue of issues) {
      const offset = source.indexOf(issue.from, start);
      const { line, character } = getLineAndCharacter(lineStarts, offset >= 0 ? offset : start);
      findings.push(
        `${relPath}:${line + 1}:${character + 1} Tailwind class \`${issue.from}\` can be written as \`${issue.to}\``,
      );
    }
  }

  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') return;
    if (node.type === 'Literal' && typeof node.value === 'string') {
      checkLiteral(node.value, node.start);
      return;
    }
    if (node.type === 'TemplateElement' && typeof node.value?.cooked === 'string') {
      checkLiteral(node.value.cooked, node.start);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'source' && node.type === 'ExportNamedDeclaration') continue;
      if (child && typeof child === 'object') visit(child);
    }
  }

  visit(program);
}

function scanCssFile(ds, filePath, relPath, findings) {
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const match = /@apply\s+([^;]+);?/.exec(lines[i]);
    if (!match) continue;
    const issues = findNonCanonical(ds, match[1].trim().split(/\s+/));
    for (const issue of issues) {
      findings.push(
        `${relPath}:${i + 1} Tailwind @apply class \`${issue.from}\` can be written as \`${issue.to}\``,
      );
    }
  }
}

async function main() {
  const css = readFileSync(CSS_ENTRY, 'utf8');
  const ds = await tailwindcss.__unstable__loadDesignSystem(css, {
    base: path.dirname(CSS_ENTRY),
    async loadStylesheet(id, base) {
      const resolved = resolveStylesheet(id, base);
      return {
        path: resolved,
        base: path.dirname(resolved),
        content: readFileSync(resolved, 'utf8'),
      };
    },
  });

  const files = [];
  for (const root of SCAN_ROOTS) collectSourceFiles(root, files);

  const findings = [];
  for (const filePath of files) {
    const relPath = path.relative(ROOT_DIR, filePath).replaceAll('\\', '/');
    if (filePath.endsWith('.css')) {
      scanCssFile(ds, filePath, relPath, findings);
    } else {
      scanTypeScriptFile(ds, filePath, relPath, findings);
    }
  }

  if (findings.length > 0) {
    console.error(
      `Found ${findings.length} non-canonical Tailwind CSS class(es) (suggestCanonicalClasses):\n${findings.join('\n')}`,
    );
    process.exit(1);
  }

  console.log(`Tailwind canonical classes verified across ${files.length} UI source files.`);
}

await main();
