const $ = (id) => document.getElementById(id);
/** Build an element. Text always goes in as text, so a posting cannot inject HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node[key] = value;
    else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}
const TYPES = { Internship: 'Internships', Job: 'Full-time', Postdoc: 'Postdocs', all: 'All' };
const FIT = { good: ['AI: good fit', 'good', 0], possible: ['AI: possible', 'mid', 1], poor: ['AI: poor fit', 'bad', 3] };
let type = localStorage.getItem('type') ?? 'Internship';
let state = null, tab = 'todo', selected = null, shown = '', listed = '', localError = '', visibleIds = [];
const TABS = {
  todo: ['To review', (j) => !j.deleted && !state.statuses.includes(j.status)],
  applied: ['Applied', (j) => !j.deleted && state.statuses.includes(j.status)],
  deleted: ['Deleted', (j) => j.deleted],
};

async function post(action, body = {}) {
  const res = await fetch(`/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error);
  return out;
}
async function act(action, body) {
  try { localError = ''; await post(action, body); } catch (error) { localError = error.message; }
  await refresh();
}
async function refresh() {
  try { state = await (await fetch('/api/state')).json(); } catch { bar('error', 'JobFinder is not running. Close this window and open JobFinder again.'); return; }
  render();
}

function bar(id, text) { $(id).hidden = !text; $(id).firstElementChild.textContent = text || ''; }
const tone = (n) => (n >= 75 ? 'good' : n >= 50 ? 'mid' : 'bad');
const pct = (job) => job.result?.score ?? job.before?.score ?? null;

function render() {
  bar('setup', !state.hasCv ? 'cv.md is missing, so resumes and scores are not available yet. Put your CV in cv.md in the JobFinder folder.'
    : state.models === null ? 'Ollama is not running. You can still make resumes with "No AI".' : '');
  $('tasks').replaceChildren(...state.tasks.map((t) => el('div', { class: 'bar' },
    el('span', {}, `${t.label}: ${t.step} (${Math.floor(t.seconds / 60)}:${String(t.seconds % 60).padStart(2, '0')})${t.waiting ? `, ${t.waiting} waiting` : ''}`),
    el('button', { onclick: () => act('stop', { lane: t.lane }) }, 'Stop'))));
  const running = new Set(state.tasks.map((t) => t.kind));
  $('scan').disabled = running.has('scan'); $('wide').disabled = running.has('wide'); $('rank').disabled = running.has('rank') || !state.models?.length;
  bar('error', localError || state.error?.text);
  document.documentElement.style.setProperty('--top', `${document.querySelector('main').offsetTop}px`);

  const options = [...(state.models ?? []), ''];
  if ($('model').dataset.for !== options.join()) {
    const saved = localStorage.getItem('model');
    const pick = [saved, state.defaultModel, options[0]].find((m) => m != null && options.includes(m));
    $('model').dataset.for = options.join();
    $('model').replaceChildren(...options.map((m) => el('option', { value: m, selected: m === pick }, m || 'No AI (reorder only)')));
  }

  $('tabs').replaceChildren(...Object.entries(TABS).map(([key, [label, test]]) => el('button', {
    'aria-pressed': String(tab === key), onclick: () => { tab = key; selected = null; render(); },
  }, `${label} ${state.jobs.filter(test).length}`)));

  const inTab = state.jobs.filter(TABS[tab][1]);
  $('types').replaceChildren(...Object.entries(TYPES).map(([key, label]) => el('button', {
    'aria-pressed': String(type === key), onclick: () => { type = key; localStorage.setItem('type', key); selected = null; render(); },
  }, `${label} ${key === 'all' ? inTab.length : inTab.filter((j) => j.type === key).length}`)));
  const jobs = inTab.filter((j) => type === 'all' || j.type === type);
  // Good fits first, then unchecked ones, titles that name your subjects before others, then by score; past seasons last. Scores from very few keywords count for less.
  const order = (j) => (j.passed ? 100 : 0) + (FIT[j.ai?.fit]?.[2] ?? 2) * 10 + (j.onTopic ? 0 : 5);
  const weight = (j) => (pct(j) ?? -1) * Math.min(1, j.keywordCount / 6);
  if (tab === 'todo') jobs.sort((a, b) => order(a) - order(b) || weight(b) - weight(a));
  visibleIds = jobs.map((j) => j.id);
  if (!jobs.some((j) => j.id === selected)) selected = jobs[0]?.id ?? null;
  const listKey = JSON.stringify([jobs, selected, tab, type, state.tasks.map((t) => t.jobId), state.queued]);
  if (listKey !== listed) {
    listed = listKey;
    const focus = document.activeElement?.dataset?.job;
    $('list').replaceChildren(...(jobs.length ? jobs.map(jobRow) : [el('p', { class: 'empty' }, { todo: 'Nothing here yet. Press "Add a job" to paste a link, or "Find jobs" to search.', applied: 'Jobs you mark as applied are kept here with their description and resume.', deleted: 'Nothing deleted.' }[tab])]));
    if (focus) document.querySelector(`[data-job="${focus}"]`)?.focus();
  }
  const job = jobs.find((j) => j.id === selected);
  const working = job && isWorking(job);
  const key = JSON.stringify([job, working, state.hasCv]);
  if (key !== shown) { shown = key; $('detail').replaceChildren(...(job ? detail(job, working) : [])); }
}

const isWorking = (job) => state.tasks.some((t) => t.jobId === job.id) || state.queued.includes(job.id);
function jobRow(job) {
  const n = pct(job);
  const label = state.tasks.some((t) => t.jobId === job.id) ? 'Working' : state.queued.includes(job.id) ? 'Waiting to be read' : job.deleted ? 'Deleted' : job.status === 'tailored' ? 'Resume ready' : state.statuses.includes(job.status) ? `${job.status}, applied ${job.appliedOn}` : job.closed ? 'Looks closed' : job.limited ? 'Waiting for the job site' : !job.hasJd ? 'Needs description' : 'New';
  return el('button', { class: 'job', 'data-job': job.id, 'aria-current': String(job.id === selected), onclick: () => { selected = job.id; render(); } },
    el('span', {}, el('b', {}, job.title), [job.company, job.location].filter(Boolean).join(', '), el('br'), el('small', { class: 'dim' }, job.term ? el('span', { class: 'tag' }, job.passed ? `${job.term} (past)` : job.term) : null, label), job.ai ? el('small', { class: FIT[job.ai.fit][1] }, ` · ${FIT[job.ai.fit][0]}`) : null, job.visa?.length ? el('small', { class: 'mid' }, ' · Visa note') : null),
    el('span', {}, el('span', { class: `pct ${n == null ? 'dim' : tone(n)}` }, n == null ? '–' : `${n}%`)));
}

function detail(job, working) {
  const applied = state.statuses.includes(job.status);
  const r = job.result, s = r ?? job.before;
  const out = [el('h2', {}, job.title), el('div', { class: 'dim' }, [job.company, job.location].filter(Boolean).join(', ')),
    el('div', {}, el('span', { class: 'tag' }, job.type === 'Job' ? 'Full-time or other' : job.type), job.term ? el('span', { class: 'tag' }, job.passed ? `${job.term} (past)` : job.term) : null)];
  const row = el('div', { class: 'row' });
  if (job.deleted) row.append(el('button', { onclick: () => act('restore', { id: job.id }) }, 'Restore'));
  else {
    if (!applied) row.append(el('button', { class: r ? '' : 'primary', disabled: working || !state.hasCv, onclick: () => act('tailor', { id: job.id, model: $('model').value }) }, r ? 'Make resume again' : 'Tailor resume'));
    if (job.url) row.append(el('a', { class: `btn ${r && !applied ? 'primary' : ''}`, href: job.url, target: '_blank', rel: 'noopener noreferrer' }, applied ? 'Open job page' : 'Apply on job page'));
    if (!applied) row.append(el('button', { disabled: working, onclick: () => {
      const missing = [!r && 'resume', !job.hasJd && 'description'].filter(Boolean).join(' or ');
      if (confirm(`Mark as applied to ${job.company}?${missing ? `\n\nThere is no ${missing} to save for this job.` : '\n\nThe description and this resume will be saved.'}`)) { tab = 'applied'; selected = job.id; act('applied', { id: job.id }); }
    } }, 'I applied'));
    else row.append(el('label', { style: 'margin:0' }, 'Status ', el('select', { onchange: (e) => act('status', { id: job.id, status: e.target.value }) }, state.statuses.map((v) => el('option', { value: v, selected: v === job.status }, v)))));
    row.append(el('button', { class: 'danger', disabled: working, onclick: () => act('delete', { id: job.id }) }, 'Delete'));
  }
  out.push(row);
  if (job.note) out.push(el('p', { class: 'mid' }, job.note));
  if (job.ai) out.push(el('p', {}, el('b', { class: FIT[job.ai.fit][1] }, `${FIT[job.ai.fit][0]}. `), job.ai.reason, el('br'), el('small', { class: 'dim' }, `Degree asked for, as the AI read it: ${job.ai.level}. Opinion of ${job.ai.model} on this PC; it can be wrong.`)));
  if (job.visa?.length) out.push(el('h3', {}, 'Work authorization: read before applying'), el('ul', {}, job.visa.map((t) => el('li', { class: 'mid' }, t))));
  if (job.flagged) out.push(el('p', { class: 'mid' }, 'This posting contains hidden text or instructions aimed at an AI. Read it carefully.'));
  if (job.folder) out.push(el('p', { class: 'dim' }, `Saved in ${job.folder}`));

  if (s) {
    out.push(el('h3', {}, 'ATS keyword match'));
    if (s.score == null) out.push(el('p', {}, 'No known keywords were found in this posting. Add terms from your field to local-ai/gui/keywords.txt.'));
    else {
      out.push(el('p', {}, el('span', { class: `pct ${tone(s.score)}` }, `${s.score}%`), r ? ` in this resume (your full CV: ${job.before.score}%)` : ' in your full CV', el('br'),
        el('small', { class: 'dim' }, `${s.matched.length} of ${job.keywordCount} keywords from the posting. An estimate: employers' systems score differently.${job.keywordCount < 5 ? ' Few keywords were found, so read this score loosely.' : ''}`)));
      if (s.matched.length) out.push(el('div', { class: 'chips' }, s.matched.map((k) => el('span', { class: 'has' }, k))));
      if (s.missing.length) out.push(el('p', {}, 'Not in your CV or resume. Add one to cv.md only if it is true:'), el('div', { class: 'chips' }, s.missing.map((k) => el('span', {}, k))));
    }
  }
  if (r) {
    out.push(el('h3', {}, 'Resume'));
    out.push(el('p', {}, r.checks.map((c) => el('span', { class: c.ok ? 'good' : 'bad' }, `${c.ok ? '✓' : '✗'} ${c.text}   `))));
    if (r.aiNote) out.push(el('p', { class: 'dim' }, r.aiNote));
    if (r.changes.length) out.push(el('details', { open: true }, el('summary', {}, `${r.changes.length} lines reworded by ${r.model}. Check them.`), r.changes.map((c) => el('div', { class: 'change' }, el('p', {}, c.text), el('p', { class: 'dim' }, `Your CV: ${c.original}`)))));
    if (r.refused.length) out.push(el('details', {}, el('summary', {}, `${r.refused.length} AI rewrites refused; your wording was kept`), r.refused.map((c) => el('div', { class: 'change' }, el('p', {}, c.text), el('p', { class: 'dim' }, `Reason: ${c.problem}`)))));
    if (r.leftOut.length) out.push(el('details', {}, el('summary', {}, `${r.leftOut.length} lines left out to fit 2 pages`), el('ul', {}, r.leftOut.map((t) => el('li', {}, t)))));
    out.push(el('p', {}, el('a', { class: 'btn', href: `/pdf/${job.id}`, target: '_blank' }, 'Open PDF'), ' ', el('a', { class: 'btn', href: `/pdf/${job.id}`, download: `Resume - ${job.company}.pdf` }, 'Download PDF')));
    out.push(el('iframe', { src: `/pdf/${job.id}?${Date.now()}`, title: 'Resume preview' }));
  }
  out.push(el('h3', {}, 'Job description'));
  if (job.hasJd) {
    const pre = el('pre', {}, 'Loading');
    fetch(`/jd/${job.id}`).then((x) => x.text()).then((t) => { pre.textContent = t; });
    out.push(pre);
  }
  if (!applied && !job.deleted) {
    const box = el('textarea', { 'aria-label': 'Job description', placeholder: 'Paste the full job description' });
    const form = [box, el('div', { class: 'row' }, el('button', { disabled: working, onclick: () => act('describe', { id: job.id, description: box.value }) }, 'Save description'))];
    out.push(job.hasJd ? el('details', {}, el('summary', {}, 'Replace the description'), form) : el('div', {}, form));
  }
  return out;
}

$('model').onchange = (e) => localStorage.setItem('model', e.target.value);
$('scan').onclick = () => act('scan');
$('wide').onclick = () => act('wide');
$('rank').onclick = () => act('rank', { model: $('model').value, ids: visibleIds });
$('dismiss').onclick = () => act('dismiss');
$('add').onclick = () => { $('f-error').textContent = ''; $('dialog').showModal(); };
$('f-cancel').onclick = () => $('dialog').close();
$('f-save').onclick = async () => {
  const body = Object.fromEntries(['url', 'company', 'title', 'location', 'description'].map((k) => [k, $(`f-${k}`).value]));
  try {
    const { id } = await post('add', body);
    for (const k of Object.keys(body)) $(`f-${k}`).value = '';
    $('dialog').close();
    tab = 'todo'; type = 'all'; selected = id;
  } catch (error) { $('f-error').textContent = error.message; }
  refresh();
};
refresh();
setInterval(refresh, 2000);
