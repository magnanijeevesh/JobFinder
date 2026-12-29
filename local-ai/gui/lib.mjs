/**
 * Pure logic for the JobFinder GUI: cv.md parsing, keyword score, checks on
 * model rewrites, and LaTeX rendering. No I/O except reading keywords.txt.
 */
import { readFileSync } from 'node:fs';
import { keywordCount } from '../../keyword-match.mjs';
import { extractSkills } from '../../skill-extract.mjs';

// ---------- cv.md ----------
const DATE = /\b(?:19|20)\d{2}\b/;
const plain = (s) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '')
  .replace(/(^|[^\w*])\*(\S(?:[^*]*\S)?)\*(?!\w)/g, '$1$2').trim();

function kindOf(title) {
  if (/summary|profile|objective|about/i.test(title)) return 'summary';
  if (/skill|technolog|competenc/i.test(title)) return 'skills';
  if (/education/i.test(title)) return 'education';
  if (/experience|employment|work history|appointments/i.test(title)) return 'experience';
  if (/project/i.test(title)) return 'projects';
  return 'other';
}

/** Read cv.md into {name, contact[], sections[{title, kind, text, skills, entries, items}]}. */
export function parseCv(md) {
  const cv = { name: '', contact: [], sections: [] };
  let section = null, entry = null, last = null, bulletId = 0;
  const newEntry = (org, location = '') => {
    entry = { org, title: '', dates: '', location, bullets: [] };
    section.entries.push(entry);
    last = null;
  };
  for (const raw of md.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^([-*_])\1{2,}$/.test(line)) { last = null; continue; }
    let m;
    if ((m = line.match(/^#\s+(.*)/))) {
      if (!cv.name) cv.name = plain(m[1]).replace(/^(?:cv|resume|curriculum vitae)\s*(?:--|[—–:-])\s*/i, '');
      continue;
    }
    if ((m = line.match(/^##\s+(.*)/))) {
      const title = plain(m[1]);
      section = { title, kind: kindOf(title), text: '', skills: [], entries: [], items: [] };
      cv.sections.push(section);
      entry = last = null;
      continue;
    }
    if (!section) {
      const own = cv.name && plain(line).match(/^(?:[-*]\s+)?(headline|availability):\s*(.*)$/i);
      if (own) cv[own[1].toLowerCase()] = own[2];   // shown under the name on resumes only
      else if (cv.name) cv.contact.push(...plain(line).split(/\s*\|\s*/).map((p) => p.replace(/^(?:[-*]\s+)?[A-Za-z ]+:\s+/, '')).filter(Boolean));
      continue;
    }
    const bullet = raw.match(/^(\s*)(?:[-*•+]|\d+[.)])\s+(.*)/);
    if (section.kind === 'summary') { section.text = `${section.text} ${plain(bullet?.[2] ?? line)}`.trim(); continue; }
    if (section.kind === 'skills') {
      const text = plain((bullet?.[2] ?? line).replace(/^#+\s*/, ''));
      const at = text.indexOf(':');
      const items = splitItems(at > 0 ? text.slice(at + 1) : text);
      section.skills.push({ category: at > 0 ? text.slice(0, at).trim() : '', items });
      continue;
    }
    if ((m = line.match(/^#{3,}\s+(.*)/))) {
      const [org, ...rest] = plain(m[1]).split(/\s+(?:--|—|–|\|)\s+/);
      const dates = rest.find((r) => DATE.test(r)) ?? '';
      newEntry(org, rest.filter((r) => r !== dates).join(', '));
      entry.dates = dates;
      continue;
    }
    if (bullet) {
      last = { id: `b${++bulletId}`, text: plain(bullet[2]) };
      (entry ? entry.bullets : section.items).push(last);
      continue;
    }
    if (last) { last.text += ` ${plain(line)}`; continue; }        // wrapped bullet
    if (entry) {
      // A bold line after bullets is a second title at the same employer.
      if (entry.bullets.length && /^\*\*/.test(line)) newEntry(entry.org, entry.location);
      if (entry.bullets.length) { entry.bullets.push(last = { id: `b${++bulletId}`, text: plain(line) }); continue; }
      for (const part of plain(line).split(/\s+\|\s+/)) {
        if (!entry.dates && DATE.test(part) && part.length < 45) entry.dates = part;
        else if (!entry.title) entry.title = part;
        else if (!entry.location) entry.location = part;
        else entry.bullets.push(last = { id: `b${++bulletId}`, text: part });
      }
      continue;
    }
    section.items.push(last = { id: `b${++bulletId}`, text: plain(line) });
  }
  return cv;
}

/** Split on semicolons if the line has any ("layout, build, and alignment" is one item), else on commas; never inside parentheses. */
export const joinItems = (items) => items.join(items.some((i) => i.replace(/\([^)]*\)/g, '').includes(',')) ? '; ' : ', ');
function splitItems(text) {
  const out = [''];
  let depth = 0;
  const at = /;(?![^(]*\))/.test(text) ? ';' : ',';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth <= 0 && (ch === at || ch === '|')) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map((s) => s.trim().replace(/\.$/, '')).filter(Boolean);
}

/**
 * Everything that may be left out to save space, least valuable first. Value
 * comes from the section, the line's place in cv.md (you put the main ones
 * first) and its job keywords. Jobs and degrees never vanish: each keeps its
 * heading, and a job keeps at least one line. `matches(text)` lists the job
 * keywords in a text: a line that is the only one with a keyword counts for more.
 */
// How much of each part a resume shows. The main role gets room; nothing else crowds out the rest.
export const SHOW = { mainRole: 6, otherRole: 1, roles: 2, projects: 2, projectLines: 2, skills: 7, skillLength: 210, teaching: 1, presentations: 2, leadership: 3, development: 2 };
const ORDER = [/summary|profile|objective|about/i, /skill/i, /research|experience|employment|work/i, /education/i, /project/i, /teaching/i, /publication|patent/i, /presentation|talk/i, /leadership|service|volunteer/i, /development|policy|training|certif/i, /award|honor/i];

/** The lines that together cover most of the posting's keywords; the first line always stays. */
function pick(lines, count, matches) {
  // Lines an online AI chose for this job, in its order.
  const wished = lines.filter((b) => b.wish != null).sort((a, b) => a.wish - b.wish);
  if (wished.length) return wished.slice(0, count);
  const left = [...lines], kept = [], seen = new Set();
  while (left.length && kept.length < count) {
    const value = (b) => matches(b.text).filter((k) => !seen.has(k)).length + matches(b.text).length * 0.3 - b.order * 0.15;
    const next = kept.length || !lines.some((b) => b.order === 0) ? left.reduce((a, b) => (value(b) > value(a) ? b : a)) : left.find((b) => b.order === 0);
    left.splice(left.indexOf(next), 1);
    kept.push(next);
    for (const k of matches(next.text)) seen.add(k);
  }
  return kept.sort((a, b) => a.order - b.order);
}

/** Skill rows that add a new keyword first, then the rest in their given order. */
function coverSkills(rows, matches) {
  const seen = new Set(), adds = [];
  for (const k of rows) {
    const found = matches(joinItems(k.items)).filter((w) => !seen.has(w));
    if (found.length) adds.push(k);
    for (const w of found) seen.add(w);
  }
  const chosen = [...adds, ...rows.filter((k) => !adds.includes(k))].slice(0, SHOW.skills);
  return rows.filter((k) => chosen.includes(k));
}

/** "Name, Department, 2026: details" as "Name (2026)". */
const awardName = (text) => {
  const head = text.split(/:\s/)[0], parts = head.split(/,\s+/), when = parts.at(-1);
  return parts.length > 1 && /(?:19|20)\d\d/.test(when) ? `${parts[0]} (${when})` : head;
};

/** Shape a full CV into a balanced two-page resume. Returns the lines it left out. */
export function balance(cv, matches) {
  const leftOut = [];
  const drop = (text) => { leftOut.push(text); };
  const keep = (list, kept, name) => { for (const x of list) if (!kept.includes(x)) drop(name(x)); return kept; };
  const place = (s) => { const i = /teaching/i.test(s.title) ? ORDER.findIndex((r) => r.test('teaching')) : ORDER.findIndex((r) => r.test(s.title)); return i < 0 ? ORDER.length : i; };
  for (const s of cv.sections) {
    const t = s.title, teaching = /teaching/i.test(t);
    const line = (e) => (b) => `${e.org}: ${b.text}`;
    if (/interest|hobb/i.test(t)) s.items = keep(s.items, [], (b) => b.text);
    if (s.kind === 'skills') {
      s.skills = keep(s.skills, coverSkills(s.skills, matches), (k) => `${k.category}: ${joinItems(k.items)}`);
      for (const k of s.skills) {
        let room = SHOW.skillLength;
        k.items = keep(k.items, k.items.filter((item, i) => (room -= item.length + 2) > 0 || i === 0), (item) => `${k.category}: ${item}`);
      }
    } else if (s.kind === 'experience' && !teaching) {
      const roles = s.entries.slice(0, SHOW.roles);
      s.entries = keep(s.entries, roles, (e) => [e.title, e.org].filter(Boolean).join(', '));
      s.entries.forEach((e, i) => { e.bullets = keep(e.bullets, pick(e.bullets, i ? SHOW.otherRole : SHOW.mainRole, matches), line(e)); });
    } else if (teaching) for (const e of s.entries) e.bullets = keep(e.bullets, e.bullets.slice(0, SHOW.teaching), line(e));
    else if (s.kind === 'projects') {
      const worth = (e) => new Set([e.org, e.title, ...e.bullets.map((b) => b.text)].flatMap(matches)).size + (e.bullets.length ? 0.5 : 0) - (/in development/i.test(`${e.org} ${e.title}`) ? 2 : 0);
      const wish = (e) => Math.min(...e.bullets.map((b) => b.wish ?? Infinity), 1e6);
      const best = [...s.entries].sort((a, b) => wish(a) - wish(b) || worth(b) - worth(a)).slice(0, SHOW.projects);
      s.entries = keep(s.entries, s.entries.filter((e) => best.includes(e)), (e) => e.org);
      for (const e of s.entries) e.bullets = keep(e.bullets, pick(e.bullets, SHOW.projectLines, matches), line(e));
    } else if (/presentation|talk/i.test(t)) s.items = keep(s.items, s.items.slice(0, SHOW.presentations), (b) => b.text);
    else if (/leadership|service|volunteer/i.test(t)) s.items = keep(s.items, s.items.slice(0, SHOW.leadership), (b) => b.text);
    else if (/development|policy|training|certif/i.test(t)) s.items = keep(s.items, pick(s.items, SHOW.development, matches), (b) => b.text);
    else if (/award|honor/i.test(t) && s.items.length) s.items = [{ ...s.items[0], text: `${s.items.map((b) => awardName(b.text)).join('; ')}.` }];
  }
  for (const s of cv.sections) if (/leadership|service|volunteer|development|policy/i.test(s.title)) for (const b of s.items) {
    // Long entries keep their first clause.
    const first = b.text.split('; ')[0];
    if (b.text.length > 200 && first.length > 40 && first !== b.text) { drop(b.text.slice(first.length + 2)); b.text = `${first}.`; }
  }
  for (const s of cv.sections) for (const e of s.kind === 'education' ? s.entries : []) for (const b of e.bullets) if (/\d$/.test(b.text)) b.text += '.';
  const papers = cv.sections.find((s) => /publication/i.test(s.title) && s.items.length && !s.entries.length);
  const talks = cv.sections.find((s) => /presentation|talk/i.test(s.title) && s !== papers && s.items.length && !s.entries.length);
  if (papers && talks) {
    papers.title = `${papers.title} & ${talks.title}`;
    papers.items.push(...talks.items.map((b) => ({ ...b, order: b.order + papers.items.length })));
    talks.items = [];
  }
  cv.sections = cv.sections.filter((s) => s.text || s.skills.length || s.entries.length || s.items.length)
    .map((s, i) => [place(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , s]) => s);
  return leftOut;
}

export function leastValuable(cv, matches) {
  const out = [];
  const add = (text, value, remove) => out.push({ text, value, remove });
  const rank = (b) => Math.min(b.rank, 3);
  const current = cv.sections.find((s) => s.kind === 'experience')?.entries[0];
  for (const s of cv.sections) {
    const t = s.title;
    const minor = /interest|hobb/i.test(t);
    const base = minor ? -1 : /publication|patent/i.test(t) ? 4.5 : /presentation|talk/i.test(t) ? 2 : /award|honor/i.test(t) ? 1.6 : /leadership|service|volunteer/i.test(t) ? 1.8
      : { experience: 1.6, projects: 2.2, education: 3.2 }[s.kind] ?? 0;
    s.items.forEach((b) => add(b.text, base + (minor ? 0 : rank(b) * 0.6) - b.order * 0.3 + (!minor && s.items.length === 1 ? 2.5 : 0), () => s.items.splice(s.items.indexOf(b), 1)));
    for (const e of s.entries) for (const b of e.bullets) {
      if (s.kind === 'experience' && e.bullets.length === 1) continue;
      const value = e === current ? 4 + rank(b) - b.order * 0.15 : base + rank(b) * 0.7 - b.order * 0.4;
      add(`${e.org}: ${b.text}`, value, () => {
        e.bullets.splice(e.bullets.indexOf(b), 1);
        if (!e.bullets.length && s.kind !== 'experience' && s.kind !== 'education') s.entries.splice(s.entries.indexOf(e), 1);
      });
    }
    for (const k of s.skills) if (s.skills.length > 4) add(`${k.category}: ${joinItems(k.items)}`, 3.3 + Math.min(k.rank, 3) - k.order * 0.2, () => s.skills.splice(s.skills.indexOf(k), 1));
  }
  const seen = new Map();
  const fixed = cv.sections.flatMap((s) => [s.text, ...s.entries.flatMap((e) => [e.org, e.title, ...(s.kind === 'experience' && e.bullets.length === 1 ? [e.bullets[0].text] : [])]), ...(s.skills.length > 4 ? [] : s.skills.map((k) => k.items.join(', ')))]);
  for (const text of [...fixed, ...out.map((u) => u.text)]) for (const k of matches(text)) seen.set(k, (seen.get(k) ?? 0) + 1);
  for (const u of out) if (matches(u.text).some((k) => seen.get(k) === 1)) u.value += 2.5;
  return out.sort((a, b) => a.value - b.value);
}

export const allBullets = (cv) => cv.sections.flatMap((s) => [...s.entries.flatMap((e) => e.bullets), ...s.items]);

// ---------- keywords and score ----------
export const loadGroups = (file) => readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+=\s+/));

const has = (group, text) => group.some((term) => keywordCount(term, text) > 0);

/** Keyword groups the posting asks for: the list, career-ops' skills, and cv.md skills it names. */
export function jobKeywords(jd, groups, cv = null) {
  const found = groups.filter((g) => has(g, jd));
  const extra = [...extractSkills(jd), ...(cv?.sections.flatMap((s) => s.skills.flatMap((k) => k.items)) ?? [])
    .filter((item) => item.length > 1 && item.length < 40 && keywordCount(item, jd) > 0)];
  for (const term of extra) if (!found.some((g) => has([term], g.join(' | ')) || has(g, term))) found.push([term]);
  return found;
}

export function score(keywords, text) {
  const matched = keywords.filter((g) => has(g, text)).map((g) => g[0]);
  const missing = keywords.filter((g) => !has(g, text)).map((g) => g[0]);
  return { score: keywords.length ? Math.round((100 * matched.length) / keywords.length) : null, matched, missing };
}

// ---------- internship or job ----------
const INTERN = /\b(?:interns?|internships?|co-?ops?|summer (?:student|analyst|associate|researcher)|student (?:engineer|researcher|worker|assistant)|working student|(?:summer|graduate) research program)\b/i;
/** 'Internship', 'Postdoc' or 'Job', from the title, else from how the posting describes itself. */
export function jobType(title, jd = '') {
  if (INTERN.test(title)) return 'Internship';
  if (/\bpost-?doc/i.test(title)) return 'Postdoc';
  if (/\b(?:this|the|our|a paid|week|month|summer) (?:internship|co-?op)\b/i.test(jd) && (jd.match(/\b(?:internship|co-?op)\b/gi) ?? []).length >= 3) return 'Internship';
  return 'Job';
}
/** "Summer 2027" from the title, else the first season with a year in the text. */
export function internTerm(title, jd = '') {
  for (const text of [title, jd]) {
    const m = text.match(/\b(spring|summer|fall|autumn|winter)\s*(?:of\s*)?(20\d\d)\b/i) ?? text.match(/\b(20\d\d)\s*(spring|summer|fall|autumn|winter)\b/i);
    if (m) { const [a, b] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]]; return `${a[0].toUpperCase()}${a.slice(1).toLowerCase()} ${b}`; }
  }
  return title.match(/\b20\d\d\b/)?.[0] ?? '';
}
/** True when that season has already started. */
export function termPassed(term, now = new Date()) {
  const [, season, year] = term.match(/^(?:(\w+) )?(20\d\d)$/) ?? [];
  if (!year) return false;
  const starts = { Winter: 0, Spring: 0, Summer: 5, Fall: 8, Autumn: 8 }[season] ?? 11;
  return new Date(Number(year), starts + 1, 1) < now;
}

// ---------- work authorization ----------
const VISA = /\b(?:U\.?S\.?|United States) (?:citizen(?!ship and immigration)|person\b|national\b)|\bITAR\b|export[- ]control|security clearance|(?:permanent|lawful) resident|green card|sponsor(?:ship)?\b[^.]{0,60}\b(?:visa|immigration|employment|work authori[sz]ation|not|unavailable)|\b(?:visa|immigration|not|unable to|without|no)\b[^.]{0,60}\bsponsor/i;
/** Sentences about citizenship, export control or sponsorship, for the reader to judge. */
export const visaLines = (jd) => [...new Set(jd.replace(/\bU\.\s?S\.(?:A\.)?/g, 'US').split(/(?<=[.!?])\s+|\n+/)
  .map((l) => l.trim()).filter((l) => VISA.test(l)).map((l) => (l.length > 420 ? `${l.slice(0, 420)}…` : l)))].slice(0, 5);

// ---------- checks on model rewrites ----------
const SCOPE = /\b(led|lead|leading|manag\w*|direct(?:ed|ing)|head(?:ed|ing)|own(?:ed|ing)|architect\w*|spearhead\w*|supervis\w*|oversaw|oversee\w*|found(?:ed|er)|pioneer\w*|invent\w*|expert\w*|senior|principal|built|build\w*|creat\w*|design\w*|develop\w*|launch\w*|author\w*|mentor\w*)\b/gi;
const NEUTRAL = new Set(('a an and as at by for from in into of on or per the to via with within across over under using use used that which '
  + 'through including while both each between during where its their this these is are was were be been it than then also such').split(' '));
const numbers = (s) => s.match(/\d+(?:[.,]\d+)*/g) ?? [];
const stem = (w) => (w.length > 5 ? w.slice(0, 5) : w.replace(/s$/, ''));
const words = (s) => (s.toLowerCase().match(/[\p{L}][\p{L}\p{N}+#]*/gu) ?? []);

/**
 * Why a rewrite is refused, or null. A rewrite may only reorder and rephrase
 * the original: same numbers, no new words except neutral ones and other names
 * for a keyword the original already has.
 */
export function rewriteProblem(original, text, groups, allowed = '') {
  if (typeof text !== 'string' || text.trim().length < 15) return 'empty';
  if (/[\\{}\n]/.test(text)) return 'markup';
  if (text.length > original.length * 1.6 + 30) return 'much longer than cv.md';
  const base = `${original} ${allowed}`;
  const have = numbers(original).sort().join(' ');
  if (numbers(text).sort().join(' ') !== have) return 'numbers differ from cv.md';
  const verbs = new Set((base.match(SCOPE) ?? []).map((v) => stem(v.toLowerCase())));
  const newVerb = (text.match(SCOPE) ?? []).find((v) => !verbs.has(stem(v.toLowerCase())));
  if (newVerb) return `"${newVerb}" is not in cv.md here`;
  const aliases = groups.filter((g) => has(g, base)).join(' ');
  const known = new Set(words(`${base} ${aliases}`).map(stem));
  const added = words(text).find((w) => !NEUTRAL.has(w) && !known.has(stem(w)));
  if (added) return `"${added}" is not in cv.md here`;
  // Leaving out a negation or a hedge changes the claim.
  for (const w of ['not', 'no', 'without', 'assisted', 'helped', 'supported', 'contributed', 'co', 'partially', 'familiar', 'basic']) {
    if (words(original).includes(w) && !words(text).includes(w)) return `drops "${w}"`;
  }
  return null;
}

// ---------- files ----------
/** The employer's number for the position: from the posting's text, else from its link. */
export function positionNumber(link, jd = '') {
  const said = jd.match(/\b(?:job|req(?:uisition)?|position|posting|vacancy)\s*(?:id|number|no\.?|#|code|req(?:uisition)?(?:\s*id)?)\s*[:#]?\s*([A-Z]{0,4}[-_]?\d[\w-]{1,15})/i);
  if (said) return said[1];
  let url;
  try { url = new URL(link); } catch { return ''; }
  if (/\.myworkdayjobs\.com$/.test(url.hostname)) return url.pathname.match(/_([A-Z]{0,5}[-_]?\d[\w-]*)\/?$/i)?.[1].replace(/-\d$/, '') ?? '';
  for (const key of ['jobId', 'job_id', 'gh_jid', 'reqId', 'requisitionId']) if (/^[\w-]{2,16}$/.test(url.searchParams.get(key) ?? '')) return url.searchParams.get(key);
  return url.pathname.match(/\/(?:jobs?|requisition|postings?|job_details|[\w-]+)\/([A-Z]{0,4}\d{3,16})(?=[/-]|$)/i)?.[1] ?? '';
}

/** Whether a text supports a skill: by name, or with all its words in one line ("aligned the optics" for "optical alignment"). */
const supports = (group, text) => has(group, text) || text.split(/\n/).some((line) => {
  const there = new Set(words(line).map(stem));
  return group.some((term) => { const parts = words(term); return parts.length > 1 && parts.every((w) => there.has(stem(w))); });
});

/**
 * The same for a strong model, which may use ordinary words of its own. Still
 * refused: other numbers, stronger verbs, and skills, names or posting words
 * that the line (or, for posting words, the CV) does not have.
 */
export function rewordProblem(original, text, { groups, cv, posting, allowed = '' }) {
  const base = `${original} ${allowed}`;
  if (typeof text !== 'string' || text.trim().length < 15) return 'empty';
  if (/[\\{}\n]/.test(text)) return 'markup';
  if (text.length > original.length * 1.5 + 40) return 'much longer than cv.md';
  const own = new Set(numbers(base)), number = numbers(text).find((n) => !own.has(n));
  if (number) return `the number ${number} is not in this line of cv.md`;
  const verbs = new Set((base.match(SCOPE) ?? []).map((v) => stem(v.toLowerCase())));
  const verb = (text.match(SCOPE) ?? []).find((v) => !verbs.has(stem(v.toLowerCase())));
  if (verb) return `"${verb}" is not in this line of cv.md`;
  const lines = `${original}\n${allowed.replace(/, /g, '\n')}`;
  const skill = [...groups, ...[...extractSkills(text)].map((x) => [x])].find((g) => has(g, text) && !supports(g, lines));
  if (skill) return `"${skill[0]}" is not in this line of cv.md`;
  const line = new Set(words(base).map(stem)), all = new Set(words(cv).map(stem)), asked = new Set(words(posting).map(stem));
  const name = [...text.matchAll(/(?<=\S\s)[A-Z][\p{L}\d+#-]+/gu)].map((m) => m[0]).find((w) => words(w).some((x) => !line.has(stem(x))));
  if (name) return `"${name}" is not in this line of cv.md`;
  const added = words(text).find((w) => !NEUTRAL.has(w) && !all.has(stem(w)) && asked.has(stem(w)));
  if (added) return `"${added}" comes from the posting, not from cv.md`;
  for (const w of ['not', 'no', 'without', 'assisted', 'helped', 'supported', 'contributed', 'co', 'partially', 'familiar', 'basic', 'development']) {
    if (words(original).includes(w) && !words(text).includes(w)) return `drops "${w}"`;
  }
  return null;
}

/** Your_Name_Resume_Laser-Intern_Company_904: safe on every system and upload form. */
export function documentName(person, kind, { title, company, number }) {
  const clean = (text, max) => {
    const all = String(text ?? '').normalize('NFKD').replace(/[^\w\s-]/g, ' ').trim().split(/[\s_-]+/).filter(Boolean);
    while (all.length > 1 && all.join('-').length > max) all.pop();
    return all.join('-').slice(0, max);
  };
  return [clean(person, 30).replace(/-/g, '_'), kind, clean(title, 45), clean(company, 20), clean(number, 16)].filter(Boolean).join('_');
}

/** A CV, as trimmed for one job, back in the style of cv.md. */
export function cvMarkdown(cv) {
  const out = [...(cv.name ? [`# ${cv.name}`, ''] : []), ...(cv.headline ? [`**Headline:** ${cv.headline}`] : []), cv.contact.join(' | '), ...(cv.availability ? [`**Availability:** ${cv.availability}`] : [])];
  const list = (items) => items.map((b) => `- ${b.text}`);
  for (const s of cv.sections) {
    if (/^references?$/i.test(s.title) || !(s.text || s.skills.some((k) => k.items.length) || s.entries.length || s.items.length)) continue;
    out.push('', `## ${s.title}`, '');
    if (s.text) out.push(s.text);
    for (const k of s.skills) if (k.items.length) out.push(`- ${k.category ? `**${k.category}:** ` : ''}${joinItems(k.items)}`);
    for (const e of s.entries) out.push(`### ${[e.org, e.location].filter(Boolean).join(' -- ')}`, '', ...(e.title ? [`**${e.title}**`] : []), ...(e.dates ? [e.dates] : []), '', ...list(e.bullets), '');
    out.push(...list(s.items));
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

// ---------- cover letters and answers ----------
/** Questions only the candidate may answer: never handed to the model. */
export const personalQuestion = (text) => /\b(?:visa|sponsor(?:ship|ed)?|work authori[sz]ation|(?:legally )?authori[sz]ed to work|right to work|citizen(?:ship)?|green card|permanent resident|immigration|nationality|gender|pronouns?|race(?! condition)|ethnicity|disabilit(?:y|ies)|veteran|criminal|salary|compensation expectations?|date of birth)\b/i.test(text) || IMMIGRATION.test(text);
const IMMIGRATION = /\b(?:F-?1|J-?1|H-?1B|OPT|CPT|EAD)\b/;
const mentionsVisa = (text) => /\b(?:visa|sponsorship|work authori[sz]ation|authori[sz]ed to work|citizen(?:ship)?|green card|permanent resident|immigration)\b/i.test(text) || IMMIGRATION.test(text);

/** A leading role the CV line about the same work does not give: "led" where it says "built". */
const LEADING = /\b(?:led|lead|leading|headed|directed|managed|managing|supervised|founded|pioneered|spearheaded|oversaw|solely|single-handedly)\b/i;
function upgradedRole(sentence, own) {
  const verb = sentence.match(LEADING)?.[0];
  if (!verb) return null;
  const about = (text) => new Set(words(text).filter((w) => w.length > 3 && !NEUTRAL.has(w) && !LEADING.test(w)).map(stem));
  const topic = about(sentence);
  let best = '', most = 1;
  for (const line of own.split(/\n|;/)) { const n = [...about(line)].filter((w) => topic.has(w)).length; if (n > most) [best, most] = [line, n]; }
  return LEADING.test(best) ? null : verb;
}

/** Sentences of a draft that say something neither the CV nor the posting supports. */
export function claimProblems(text, { own, posting, groups }) {
  const ownNumbers = new Set(numbers(own)), allNumbers = new Set([...ownNumbers, ...numbers(posting)]);
  // Without dots too, so "Ph.D." also covers "PhD".
  const known = new Set(words(`${own} ${posting} ${own.replace(/\./g, '')}`).map(stem));
  const out = [];
  for (const sentence of text.split(/\n+|(?<=[.!?])(?<!\b(?:Ph\.D|M\.Sc|B\.Sc|Prof|Dr)\.)\s+(?=["“(\[]?[A-Z])/).map((x) => x.trim()).filter(Boolean)) {
    const mine = /\b(?:I|my)\b/i.test(sentence);
    // Interest in the company's own work is not a claim of experience.
    const interest = /\b(?:interest\w*|excit\w+|drawn|eager|keen|learn|look forward|your)\b/i.test(sentence) && !/\b(?:experienced?|skill\w*|expert\w*|proficien\w+|background|I have|I've|my work)\b/i.test(sentence);
    const number = numbers(sentence).find((n) => !(mine ? ownNumbers : allNumbers).has(n));
    const skill = mine && !interest && [...groups, ...[...extractSkills(sentence)].map((x) => [x])].find((g) => g.some((t) => t.length > 2) && has(g, sentence) && !supports(g, own));
    // A name in the middle of a sentence: an employer, school, tool or award.
    const name = [...sentence.matchAll(/(?<=[\p{L}\d,;:'’)] )[A-Z][\p{L}\d+#-]{2,}/gu)].map((m) => m[0]).find((w) => words(w).some((x) => !known.has(stem(x)) && !NEUTRAL.has(x)));
    const problem = mentionsVisa(sentence) ? 'mentions work authorization' : number ? `the number ${number} is not in your CV` : skill ? `"${skill[0]}" is not in your CV` : name && !/^\[?ADD\b/.test(name) ? `"${name}" is not in your CV or the posting` : null;
    const role = !problem && mine && upgradedRole(sentence, own);
    if (problem) out.push({ sentence, problem });
    // Worth a look, but not certainly wrong.
    else if (role) out.push({ sentence, problem: `your CV does not say "${role}" about this work`, doubt: true });
  }
  return out;
}

/** The letter in the look of the resume. The text is plain paragraphs. */
export function renderLetter(template, cv, { company, date, text }) {
  const head = template.slice(0, template.indexOf('\\begin{document}')).replace(/^%.*\r?\n/gm, '').replaceAll('{{NAME}}', esc(cv.name))
    .replace('[10pt,', '[11pt,').replace(/\[top=[^\]]*\]\{geometry\}/, '[margin=1in]{geometry}').replace('\\pagestyle{fancy}', '\\pagestyle{empty}').replace('- Resume}', '- Cover Letter}');
  const paragraphs = text.trim().split(/\n\s*\n/).map((p) => esc(p.replace(/\s*\n\s*/g, ' ').trim())).filter(Boolean);
  // Named spaces: the fact check would read "9pt" beside a word as a claim.
  return `${head}\\newcommand{\\blockgap}{\\par\\vspace{12pt}}\n\\newcommand{\\paragraphgap}{\\par\\vspace{9pt}}\n\\begin{document}\n\n\\begin{center}\n  {\\LARGE\\bfseries ${esc(cv.name)}}\\par\\vspace{3pt}\n  ${cv.contact.map(contactTex).join(' | ')}\n\\end{center}\n\\blockgap\n\n`
    + `${esc(date)}\\blockgap\n${esc(company)}\\blockgap\n\n${paragraphs.join('\\paragraphgap\n\n')}\\par\n\n\\end{document}\n`;
}

// ---------- LaTeX ----------
const MATH = { '→': '\\rightarrow', '←': '\\leftarrow', '≥': '\\geq', '≤': '\\leq', '≈': '\\approx', '∼': '\\sim', '−': '-', '∞': '\\infty', '√': '\\surd', '∇': '\\nabla', '∂': '\\partial',
  'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\epsilon', 'η': '\\eta', 'θ': '\\theta', 'κ': '\\kappa', 'λ': '\\lambda', 'μ': '\\mu', 'π': '\\pi', 'ρ': '\\rho', 'σ': '\\sigma', 'τ': '\\tau', 'φ': '\\phi', 'χ': '\\chi', 'ω': '\\omega', 'Δ': '\\Delta', 'Ω': '\\Omega' };
const PLAIN = { '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
export const esc = (s) => String(s).replace(/(^|[\s([])"/g, '$1“').replace(/"/g, '”').replace(/[\\~^&%$#_{}]/g, (c) => PLAIN[c] ?? `\\${c}`)
  .replace(/./gsu, (c) => (MATH[c] ? `$${MATH[c]}$` : c)).replace(/ -- /g, ' – ');

function contactTex(part) {
  if (/^\S+@\S+\.\S+$/.test(part)) return `\\href{mailto:${esc(part)}}{${esc(part)}}`;
  if (/^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/.test(part)) return `\\href{${esc(/^http/.test(part) ? part : `https://${part}`)}}{${esc(part.replace(/^https?:\/\//, ''))}}`;
  return esc(part);
}

const itemList = (bullets) => (bullets.length
  ? ['\\resumeItemListStart', ...bullets.map((b) => `  \\resumeItem{${esc(b.text)}}`), '\\resumeItemListEnd'] : []);

/** Fill the template: its preamble and macros, with the body made from the CV sections. */
export function renderTex(template, cv) {
  const head = template.slice(0, template.indexOf('\\begin{document}')).replace(/^%.*\r?\n/gm, '').replaceAll('{{NAME}}', esc(cv.name));
  const body = ['\\begin{document}', '', '\\begin{center}', `  {\\LARGE\\bfseries ${esc(cv.name)}}\\par\\vspace{3pt}`,
    ...(cv.headline ? [`  ${esc(cv.headline)}\\par\\vspace{2pt}`] : []), `  {\\small ${cv.contact.map(contactTex).join(' | ')}\\par}`,
    ...(cv.availability ? [`  \\vspace{2pt}\\textit{${esc(cv.availability)}}\\par`] : []), '\\end{center}'];
  for (const s of cv.sections) {
    if (/^references?$/i.test(s.title)) continue;
    const part = [];
    if (s.text) part.push(esc(s.text));
    for (const k of s.skills) if (k.items.length) part.push(k.category ? `\\resumeSkill{${esc(k.category)}}{${esc(joinItems(k.items))}}` : `${esc(joinItems(k.items))}\\par`);
    for (const e of s.entries) {
      part.push(!e.title
        ? `\\resumeProjectHeading{${esc([e.org, e.location].filter(Boolean).join(', '))}}{${esc(e.dates)}}`
        : s.kind === 'projects' ? `\\resumeSubheading{${esc(e.title)}}{${esc(e.dates)}}{${esc(e.org)}}{${esc(e.location)}}`   // project name first, tools below
        : `\\resumeSubheading{${esc(e.org)}}{${esc(e.dates)}}{${esc(e.title)}}{${esc(e.location)}}`, ...itemList(e.bullets));
    }
    part.push(...itemList(s.items));
    if (part.length) body.push('', `\\section{${esc(s.title)}}`, ...part);
  }
  return `${head}${body.join('\n')}\n\n\\end{document}\n`;
}
