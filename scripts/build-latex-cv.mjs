#!/usr/bin/env node
/**
 * build-latex-cv.mjs -- compile a tailored .tex resume into output/<name>.pdf.
 *
 *   node scripts/build-latex-cv.mjs output/<name>.tex [--engine lualatex|xelatex|pdflatex] [--keep-log]
 *
 * Order: leftover-placeholder check -> unsafe-TeX check -> cv.md fact gate ->
 * strict field check -> compile. The strict check exists because the shared fact
 * gate lets an invented skill through and only warns about an invented title:
 * every skill, employer, title, date, school and project name must appear in cv.md.
 * Any failure stops before a PDF is written. There is deliberately no flag to
 * skip the fact gate. Compilation happens in a temp folder, so .aux/.log/.out
 * never reach output/ (or OneDrive). On failure the log tail is printed.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot } from '../path-resolver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_ROOT = getCareerOpsRoot();
const ENGINES = ['lualatex', 'xelatex', 'pdflatex'];
const TIMEOUT_MS = Number(process.env.LATEX_COMPILE_TIMEOUT_MS) || 300_000;

function die(message, code = 1) {
  console.error(`ERROR: ${message}`);
  process.exit(code);
}

const args = process.argv.slice(2);
let engine = 'lualatex';
let keepLog = false;
let input = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--engine') engine = args[++i];
  else if (args[i] === '--keep-log') keepLog = true;
  else if (args[i].startsWith('--')) die(`unknown option ${args[i]}`, 2);
  else if (input) die('pass exactly one .tex file', 2);
  else input = args[i];
}
if (!input || !input.endsWith('.tex')) die('usage: node scripts/build-latex-cv.mjs output/<name>.tex', 2);
if (!ENGINES.includes(engine)) die(`--engine must be one of ${ENGINES.join(', ')}`, 2);

const tex = resolve(input);
if (!existsSync(tex)) die(`not found: ${tex}`, 2);

// Comments are ignored; an escaped \% is text, not a comment.
const source = readFileSync(tex, 'utf8').replace(/(?<!\\)((?:\\\\)*)%.*$/gm, '$1');

const leftovers = [...new Set(source.match(/\{\{[A-Z][A-Z0-9_]*\}\}/g) ?? [])];
if (leftovers.length) die(`unfilled placeholders: ${leftovers.join(', ')}`);

// Posting text is untrusted and a resume needs none of these.
const unsafe = source.match(/\\(directlua|latelua|luaexec|luadirect|write|openout|openin|input|include|InputIfFileExists|csname|catcode)\b/);
if (unsafe) die(`refusing to compile: ${unsafe[0]} is not allowed in a resume`);

const cv = join(DATA_ROOT, 'cv.md');
if (!existsSync(cv)) die(`cv.md not found at ${cv}. It is the only source of facts, so nothing can be checked without it.`);
// The gate reads the page as one line, so "8.14/10" above the heading "Projects" looks like
// "10 projects". It gets a copy with ";" around each heading; every word is still checked.
const gateDir = mkdtempSync(join(tmpdir(), 'latex-cv-gate-'));
const gateCopy = join(gateDir, basename(tex));
writeFileSync(gateCopy, readFileSync(tex, 'utf8').replace(/^[ \t]*\\section\{.*\}[ \t]*$/gm, (heading) => `; ${heading.trim()};`));
const gate = spawnSync(process.execPath, [join(ROOT, 'verify-cv-facts.mjs'), gateCopy, '--source', cv], { cwd: ROOT, encoding: 'utf8' });
rmSync(gateDir, { recursive: true, force: true });
process.stdout.write(gate.stdout ?? '');
process.stderr.write(gate.stderr ?? '');
if (gate.status !== 0) die('fact gate blocked this resume. Remove or correct the claims above; do not work around the gate.');

// Compare letters and digits (plus + and #, for C++ and C#), so case, dashes and
// LaTeX escapes do not matter.
const norm = (text) => ` ${text.normalize('NFKC').toLowerCase()
  .replace(/\\(?:textbf|textit|emph)\b/g, '').replace(/\\([&%$#_{}])/g, '$1')
  .replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim()} `;
const cvText = norm(readFileSync(cv, 'utf8'));
const inCv = (text) => norm(text).trim() === '' || cvText.includes(norm(text));

/** Brace-balanced arguments of every \\name{..}{..} call after \\begin{document}. */
function calls(name, count) {
  const body = source.slice(source.indexOf('\\begin{document}'));
  const found = [];
  for (const match of body.matchAll(new RegExp(`\\\\${name}(?![A-Za-z])`, 'g'))) {
    let at = match.index + match[0].length;
    const out = [];
    while (out.length < count) {
      while (/\s/.test(body[at] ?? '')) at++;
      if (body[at] !== '{') die(`\\${name} needs ${count} {arguments}`);
      const start = ++at;
      for (let depth = 1; depth; at++) {
        if (at >= body.length) die(`unbalanced braces after \\${name}`);
        if (body[at] === '\\') at++;
        else if (body[at] === '{') depth++;
        else if (body[at] === '}') depth--;
      }
      out.push(body.slice(start, at - 1));
    }
    found.push(out);
  }
  return found;
}
const skills = calls('resumeSkill', 2).flatMap(([, items]) => items.split(/[,;|]/));
const fields = [...calls('resumeSubheading', 4), ...calls('resumeProjectHeading', 2)].flat();
const unsupported = [...skills, ...fields].map((t) => t.trim()).filter((t) => !inCv(t));
if (unsupported.length) die(`not found in cv.md: ${unsupported.join(' | ')}. Use cv.md's wording or remove them.`);

const work = mkdtempSync(join(tmpdir(), 'latex-cv-'));
try {
  const name = basename(tex, '.tex');
  copyFileSync(tex, join(work, 'cv.tex'));
  // Two passes: hyperref writes its outline on the first.
  for (let pass = 1; pass <= 2; pass++) {
    const run = spawnSync(engine, ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', 'cv.tex'],
      { cwd: work, encoding: 'utf8', timeout: TIMEOUT_MS });
    if (run.error?.code === 'ENOENT') die(`${engine} is not on PATH (install MiKTeX or TinyTeX)`);
    if (run.error || run.status !== 0) {
      const log = join(work, 'cv.log');
      console.error((existsSync(log) ? readFileSync(log, 'utf8') : run.stdout ?? '').split(/\r?\n/).slice(-40).join('\n'));
      throw new Error(`${engine} failed: ${run.error?.message ?? `exit ${run.status}`}`);
    }
  }
  const outDir = join(DATA_ROOT, 'output');
  mkdirSync(outDir, { recursive: true });
  const pdf = join(outDir, `${name}.pdf`);
  copyFileSync(join(work, 'cv.pdf'), pdf);
  const log = readFileSync(join(work, 'cv.log'), 'utf8');
  if (keepLog) copyFileSync(join(work, 'cv.log'), join(outDir, `${name}.log`));
  const pages = Number(log.match(/Output written on [\s\S]*?\((\d+)\s+pages?/)?.[1]) || null;
  const overfull = (log.match(/^Overfull \\hbox/gm) ?? []).length;
  const missingGlyphs = [...new Set([...log.matchAll(/Missing character: There is no (\S+)/g)].map((m) => m[1]))];
  console.log(JSON.stringify({ ok: true, engine, pdf, pages, overfullLines: overfull, missingGlyphs }, null, 2));
  if (missingGlyphs.length) console.error(`WARNING: characters missing from the font: ${missingGlyphs.join(' ')}`);
  if (pages > 2) console.error(`WARNING: ${pages} pages. Trim to 1-2.`);
  if (overfull) console.error(`WARNING: ${overfull} line(s) run past the margin.`);
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
