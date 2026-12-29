#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseSync } from 'oxc-parser';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const SCAN_ROOT = path.join(ROOT_DIR, 'apps', 'console', 'src');

function collectSourceFiles(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'out' || entry === '.git') continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) collectSourceFiles(full, out);
    else if (/\.(tsx|ts)$/.test(entry)) out.push(full);
  }
}

function computeLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function getLineNumber(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function getStaticStringValue(attrValue) {
  if (!attrValue) return null;
  if (attrValue.type === 'Literal' && typeof attrValue.value === 'string') {
    return attrValue.value;
  }
  if (attrValue.type === 'JSXExpressionContainer') {
    const expr = attrValue.expression;
    if (expr?.type === 'Literal' && typeof expr.value === 'string') return expr.value;
    if (
      expr?.type === 'TemplateLiteral' &&
      expr.expressions.length === 0 &&
      expr.quasis.length === 1
    ) {
      return expr.quasis[0].value?.cooked ?? null;
    }
  }
  return null;
}

function scanFile(filePath, findings) {
  const relPath = path.relative(ROOT_DIR, filePath).replaceAll('\\', '/');
  const source = readFileSync(filePath, 'utf8');
  const { program } = parseSync(filePath, source);
  let lineStarts;

  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node.type === 'JSXOpeningElement' && node.name?.type === 'JSXIdentifier') {
      const tag = node.name.name;
      if (tag === 'select') {
        lineStarts ??= computeLineStarts(source);
        findings.push(
          `${relPath}:${getLineNumber(lineStarts, node.start)}: Use Select from @mg/ui instead of raw native <select>.`,
        );
      } else if (tag === 'input') {
        const hasCheckboxType = node.attributes?.some(
          (attr) =>
            attr.type === 'JSXAttribute' &&
            attr.name?.type === 'JSXIdentifier' &&
            attr.name.name === 'type' &&
            getStaticStringValue(attr.value) === 'checkbox',
        );
        if (hasCheckboxType) {
          lineStarts ??= computeLineStarts(source);
          findings.push(
            `${relPath}:${getLineNumber(lineStarts, node.start)}: Use Checkbox or Switch from @mg/ui instead of raw native checkbox.`,
          );
        }
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === 'object') visit(child);
    }
  }

  visit(program);
}

function main() {
  const args = process.argv.slice(2);
  const files = [];
  if (args.length > 0) {
    for (const arg of args) files.push(path.resolve(ROOT_DIR, arg));
  } else {
    collectSourceFiles(SCAN_ROOT, files);
  }
  const findings = [];
  for (const file of files) {
    if (existsSync(file) && /\.(tsx|ts)$/.test(file)) scanFile(file, findings);
  }
  if (findings.length > 0) {
    console.error(findings.join('\n'));
    process.exit(1);
  }
}

main();
