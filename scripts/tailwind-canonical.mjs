#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CSS_ENTRY = path.join(ROOT_DIR, 'apps', 'webhook-hub', 'src', 'web', 'src', 'index.css');
const SCAN_ROOTS = [
  path.join(ROOT_DIR, 'apps', 'webhook-hub', 'src', 'web', 'src'),
  path.join(ROOT_DIR, 'packages', 'ui', 'src'),
];

const req = createRequire(path.join(ROOT_DIR, 'package.json'));
const tailwindcss = req('tailwindcss');
const ts = req('typescript');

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

function scanTypeScriptFile(ds, filePath, relPath, findings) {
  const source = readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const issues = findNonCanonical(ds, node.text.split(/\s+/));
      if (issues.length > 0) {
        const start = node.getStart(sourceFile);
        for (const issue of issues) {
          const offset = source.indexOf(issue.from, start);
          const { line, character } = sourceFile.getLineAndCharacterOfPosition(
            offset >= 0 ? offset : start,
          );
          findings.push(
            `${relPath}:${line + 1}:${character + 1} Tailwind class \`${issue.from}\` can be written as \`${issue.to}\``,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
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
