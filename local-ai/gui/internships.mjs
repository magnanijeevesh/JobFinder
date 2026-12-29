/**
 * Public internship lists on GitHub, read as JSON. They cover thousands of
 * employers of every size and link to the employer's own posting.
 */
const LISTS = (year) => [
  `https://raw.githubusercontent.com/SimplifyJobs/Summer${year}-Internships/dev/.github/scripts/listings.json`,
  `https://raw.githubusercontent.com/vanshb03/Summer${year}-Internships/dev/.github/scripts/listings.json`,
];

/** The same posting without tracking parameters. */
export function cleanUrl(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return '';
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|ref$|source$|src$|gh_src$|lever-source)/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return ''; }
}

/** Open internships whose title and place pass the given filters, newest first. */
export async function findInternships({ titleOk, placeOk, passed, signal }) {
  const now = new Date();
  // From summer on, employers post for the next year.
  const years = [now.getFullYear(), now.getFullYear() + 1];
  const out = [], seen = new Set();
  let read = 0, total = 0;
  for (const link of years.flatMap(LISTS)) {
    let rows;
    try {
      const res = await fetch(link, { signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) });
      if (!res.ok) continue;   // next year's list may not exist yet
      rows = await res.json();
    } catch (error) { if (signal.aborted) throw error; continue; }
    if (!Array.isArray(rows)) continue;
    read++;
    for (const row of rows) {
      if (!row?.active || row.is_visible === false || typeof row.title !== 'string' || typeof row.company_name !== 'string') continue;
      total++;
      const terms = (row.terms ?? []).filter((t) => /20\d\d/.test(t));
      if (terms.length && terms.every((t) => passed(t))) continue;
      const places = (row.locations ?? []).filter((l) => typeof l === 'string');
      const url = cleanUrl(row.url);
      const key = `${row.company_name}|${row.title}`.toLowerCase().replace(/[^a-z0-9|]+/g, ' ');
      if (!url || seen.has(url) || seen.has(key)) continue;
      if (!titleOk(`${row.title} Intern`) || !(places.length === 0 || places.some(placeOk))) continue;
      seen.add(url).add(key);
      out.push({
        url, company: row.company_name, title: row.title, location: places.filter(placeOk).join('; ').slice(0, 120), term: terms.find((t) => !passed(t)) ?? '',
        listVisa: /citizen|sponsor/i.test(row.sponsorship ?? '') && !/^offers/i.test(row.sponsorship) ? `Internship list: ${row.sponsorship}` : '', posted: Number(row.date_posted) || 0,
      });
    }
  }
  return { read, total, found: out.sort((a, b) => b.posted - a.posted) };
}
