#!/usr/bin/env node
/**
 * PFVB static accessibility check (dependency-free).
 *
 * Scans the prerendered HTML in .next/server/app for common, mechanically
 * detectable accessibility issues. It is NOT a substitute for manual or
 * axe-based testing — it catches the class of regressions that slip in
 * silently during UI work:
 *
 *   - <html lang> present
 *   - every <img> has an alt attribute (decorative: alt="")
 *   - every <button>/<a> has accessible text (or aria-label)
 *   - exactly one <h1> per page (tool screens included)
 *   - no positive tabindex (breaks natural tab order)
 *   - inline onclick= handlers (semantic-HTML smell)
 *
 * Usage: node scripts/a11y-check.mjs [buildDir=.next/server/app]
 * Exit 1 if any FAIL is found.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const buildDir = process.argv[2] ?? ".next/server/app";
let failures = 0;
let pages = 0;

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (entry.endsWith(".html")) check(full);
  }
}

function check(file) {
  const html = readFileSync(file, "utf8");
  // Skip Next.js internal route shells with no real content.
  if (!html.includes("<main")) return;
  pages += 1;
  const page = file.replace(/\\/g, "/").split("/app")[1] || "/";

  const fail = (msg) => {
    failures += 1;
    console.log(`FAIL ${page}: ${msg}`);
  };

  if (!/<html[^>]*\slang=/i.test(html)) fail("<html> is missing lang attribute");

  const imgs = html.match(/<img\b[^>]*>/gi) ?? [];
  for (const img of imgs) {
    if (!/\balt=/i.test(img)) {
      fail(`img without alt: ${img.slice(0, 80)}`);
    }
  }

  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrs = match[1] ?? "";
    const text = (match[2] ?? "").replace(/<[^>]*>/g, "").trim();
    const hasLabel = /aria-label=/i.test(attrs) || /aria-labelledby=/i.test(attrs) || /title=/i.test(attrs);
    if (!text && !hasLabel) {
      fail(`button without accessible text: ${match[0].slice(0, 90)}`);
    }
  }

  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1] ?? "";
    const text = (match[2] ?? "").replace(/<[^>]*>/g, "").trim();
    const hasLabel = /aria-label=/i.test(attrs) || /aria-labelledby=/i.test(attrs) || /title=/i.test(attrs);
    if (!text && !hasLabel) {
      fail(`link without accessible text: ${match[0].slice(0, 90)}`);
    }
  }

  const h1s = html.match(/<h1\b/gi) ?? [];
  if (h1s.length !== 1) fail(`expected exactly 1 <h1>, found ${h1s.length}`);

  const positiveTab = html.match(/tabindex="[1-9][0-9]*"/i);
  if (positiveTab) fail(`positive tabindex found: ${positiveTab[0]}`);

  if (/onclick="/i.test(html)) fail("inline onclick= handler found (use addEventListener)");
}

try {
  walk(buildDir);
} catch (err) {
  console.error(`Cannot read build output at ${buildDir} — run \`npm run build\` first.`);
  process.exit(2);
}

console.log(`\nChecked ${pages} prerendered pages: ${failures === 0 ? "ALL A11Y CHECKS PASSED" : failures + " issue(s) found"}`);
process.exit(failures === 0 ? 0 : 1);
