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
const VIEWS = { overview: 'Overview', resume: 'Resume', letter: 'Cover letter', questions: 'Questions' };
let view = 'overview';
const typed = new Map();   // unsent text, kept while the page redraws
let useAi = null;   // the box on the Resume tab, once touched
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

/** The AI in use: '' means none. */
function model() {
  const saved = localStorage.getItem('model');
  if (saved === '' || state.models.some((m) => m.id === saved)) return saved;
  return state.defaultModel;
}
const modelName = () => state.models.find((m) => m.id === model())?.label.replace(/ \(.*/, '') ?? '';
const isOnline = () => Boolean(state.ai.services[model()]?.connected);
function renderModels() {
  const now = model(), key = JSON.stringify([state.models, now]);
  if ($('model').dataset.for === key) return;
  $('model').dataset.for = key;
  $('model').replaceChildren(...[{ id: '', label: 'None' }, ...state.models].map((m) => el('option', { value: m.id, selected: m.id === now }, m.label)), el('option', { value: 'setup' }, 'AI setup…'));
}

function render() {
  renderModels();
  bar('setup', !state.hasCv ? 'cv.md is missing, so resumes and scores are not available yet. Put your CV in cv.md in the JobFinder folder.'
    : '');
  $('tasks').replaceChildren(...state.tasks.map((t) => el('div', { class: 'bar' },
    el('span', {}, `${t.label}: ${t.step} (${Math.floor(t.seconds / 60)}:${String(t.seconds % 60).padStart(2, '0')})${t.waiting ? `, ${t.waiting} waiting` : ''}`),
    state.pasting.length && /paste the reply/.test(t.step) ? el('button', { onclick: () => { pasteLater = ''; renderPaste(); } }, 'Open') : null,
    el('button', { onclick: () => act('stop', { lane: t.lane }) }, 'Stop'))));
  const running = new Set(state.tasks.map((t) => t.kind));
  $('scan').disabled = running.has('scan'); $('wide').disabled = running.has('wide'); $('rank').hidden = !model() || model() === 'paste'; $('rank').disabled = running.has('rank');
  renderAi(); renderPaste();
  bar('error', localError || state.error?.text);
  document.documentElement.style.setProperty('--top', `${document.querySelector('main').offsetTop}px`);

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
  if (tab === 'applied') jobs.sort((a, b) => (b.appliedOn ?? '').localeCompare(a.appliedOn ?? ''));
  visibleIds = jobs.map((j) => j.id);
  if (!jobs.some((j) => j.id === selected)) selected = jobs[0]?.id ?? null;
  const listKey = JSON.stringify([jobs, selected, tab, type, state.tasks.map((t) => t.jobId), state.queued]);
  if (listKey !== listed) {
    listed = listKey;
    const focus = document.activeElement?.dataset?.job;
    const counts = state.statuses.map((v) => [v, state.jobs.filter((j) => j.status === v).length]).filter(([, n]) => n);
    $('list').replaceChildren(...(tab === 'applied' && counts.length ? [el('p', { class: 'dim', style: 'padding:0 16px' }, counts.map(([v, n]) => `${v} ${n}`).join(' · '))] : []), ...(jobs.length ? jobs.map(jobRow) : [el('p', { class: 'empty' }, { todo: 'Nothing here yet. Press "Add a job" to paste a link, or "Find jobs" to search.', applied: 'Jobs you mark as applied are kept here with their description and resume.', deleted: 'Nothing deleted.' }[tab])]));
    if (focus) document.querySelector(`[data-job="${focus}"]`)?.focus();
  }
  const job = jobs.find((j) => j.id === selected);
  const working = job && isWorking(job);
  const key = JSON.stringify([job, working, state.hasCv, view, model(), state.models]);
  if (key !== shown) {
    const same = shown && JSON.parse(shown)[0]?.id === job?.id && JSON.parse(shown)[3] === view;
    const top = $('detail').scrollTop, at = document.activeElement, focus = at?.dataset?.field, range = focus && [at.selectionStart, at.selectionEnd];
    shown = key;
    $('detail').replaceChildren(...(job ? detail(job, working) : []));
    if (same) $('detail').scrollTop = top; else $('detail').scrollTop = 0;
    const field = same && focus && document.querySelector(`[data-field="${focus}"]`);
    if (field) { field.focus({ preventScroll: true }); field.setSelectionRange(...range); }
  }
}

const isWorking = (job) => state.tasks.some((t) => t.jobId === job.id) || state.queued.includes(job.id);
function jobRow(job) {
  const n = pct(job);
  const label = state.tasks.some((t) => t.jobId === job.id) ? 'Working' : state.queued.includes(job.id) ? 'Waiting to be read' : job.deleted ? (job.status === 'Rejected' ? `Rejected, applied ${job.appliedOn}` : 'Deleted') : job.status === 'tailored' ? 'Resume ready' : state.statuses.includes(job.status) ? `${job.status}, applied ${job.appliedOn}` : job.closed ? 'Looks closed' : job.limited ? 'Waiting for the job site' : !job.hasJd ? 'Needs description' : 'New';
  return el('button', { class: 'job', 'data-job': job.id, 'aria-current': String(job.id === selected), onclick: () => { selected = job.id; render(); } },
    el('span', {}, el('b', {}, job.title), [job.company, job.location].filter(Boolean).join(', '), el('br'), el('small', { class: 'dim' }, job.term ? el('span', { class: 'tag' }, job.passed ? `${job.term} (past)` : job.term) : null, label), job.ai ? el('small', { class: FIT[job.ai.fit][1] }, ` · ${FIT[job.ai.fit][0]}`) : null, job.visa?.length ? el('small', { class: 'mid' }, ' · Visa note') : null),
    el('span', {}, el('span', { class: `pct ${n == null ? 'dim' : tone(n)}` }, n == null ? '–' : `${n}%`)));
}

/** A text box that keeps what was typed when the page redraws. */
function box(id, props, initial = '') {
  const node = el('textarea', { 'data-field': id, ...props, oninput: () => typed.set(id, node.value) });
  node.value = typed.get(id) ?? initial;
  return node;
}
function copyButton(getText) {
  const button = el('button', { onclick: async () => {
    try { await navigator.clipboard.writeText(getText()); button.textContent = 'Copied'; } catch { button.textContent = 'Select the text and copy it'; }
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  } }, 'Copy');
  return button;
}
const running = (job, ...kinds) => state.tasks.some((t) => t.jobId === job.id && kinds.includes(t.kind));
const setupRow = (text) => el('div', { class: 'row' }, el('button', { onclick: () => openAi() }, 'Set up AI (optional)'), el('small', { class: 'dim' }, text));
const how = () => (model() === 'paste' ? 'JobFinder prepares the request. You paste it into ChatGPT, Claude or Gemini and paste the reply back.'
  : isOnline() ? `${modelName()} writes it from your CV and this posting, usually in under two minutes. Both are sent to ${modelName()}; your address, phone and email are not.`
    : 'The AI on this computer writes it from your CV and this posting. It takes a few minutes and is much weaker than Claude, ChatGPT or Gemini.');

/** Use a PDF you made elsewhere. The app renames its copy and files it like its own. */
function uploadRow(job, kind, working, applied) {
  const now = kind === 'letter' ? job.letter : job.result, what = kind === 'letter' ? 'cover letter' : 'resume';
  const pick = el('input', { type: 'file', accept: '.pdf,application/pdf', hidden: true, onchange: () => {
    const file = pick.files[0];
    pick.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { localError = 'That file is larger than 10 MB.'; render(); return; }
    if (now && !confirm(applied ? `Replace the ${what} saved with this application? The old one is kept in its folder, under "replaced".` : `Use ${file.name} as the ${what} for this job? It replaces the one here.`)) return;
    const reader = new FileReader();
    reader.onerror = () => { localError = 'That file could not be opened.'; render(); };
    reader.onload = () => act('upload', { id: job.id, kind, name: file.name, data: reader.result.split(',')[1] });
    reader.readAsDataURL(file);
  } });
  return el('div', { class: 'row' }, pick, el('button', { disabled: working, onclick: () => pick.click() }, `Upload my own ${what} (PDF)`),
    now?.uploaded && !applied ? el('button', { disabled: working, onclick: () => { if (confirm(`Take this uploaded ${what} off the job? Your original file is not touched.`)) act('removeupload', { id: job.id, kind }); } }, 'Remove upload') : null,
    now?.uploaded ? el('small', { class: 'dim' }, `Uploaded: ${now.uploaded}`) : null);
}

function letterView(job, working, applied) {
  const l = job.letter, out = [];
  const id = `letter-${job.id}-${l?.made ?? 0}`;
  if (!applied) {
    const note = box(`note-${job.id}`, { class: 'short', 'aria-label': 'Anything to mention', placeholder: 'Anything to mention? For example why this company interests you. (optional)' });
    if (!model()) out.push(setupRow('Without AI, type your letter below or upload a PDF.'));
    else out.push(note, el('div', { class: 'row' }, el('button', { class: l ? '' : 'primary', disabled: working || !state.hasCv, onclick: () => {
      if (!l || confirm('Write a new letter? It replaces the text below.')) act('letter', { id: job.id, model: model(), note: note.value });
    } }, l ? 'Write it again' : 'Write cover letter')), el('p', { class: 'dim' }, `${how()} You can also type your own below, or upload a PDF.`));
  }
  if (!job.deleted) out.push(uploadRow(job, 'letter', working, applied));
  if (l?.removed?.length) out.push(el('details', { open: true }, el('summary', {}, `${l.removed.length} AI sentence${l.removed.length > 1 ? 's' : ''} removed`), l.removed.map((x) => el('div', { class: 'change' }, el('p', {}, x.sentence), el('p', { class: 'dim' }, `Reason: ${x.problem}`)))));
  if (!applied && l?.doubts?.length) out.push(el('div', { class: 'mid' }, 'Check these sentences:', el('ul', {}, l.doubts.map((x) => el('li', {}, `${x.problem}: "${x.sentence}"`)))));
  if (!applied || l) {
    const text = box(id, { class: 'tall', 'aria-label': 'Cover letter', readonly: applied || Boolean(l?.uploaded), placeholder: 'Your cover letter' }, l?.text ?? '');
    out.push(text, el('div', { class: 'row' }, applied || l?.uploaded ? null : el('button', { class: l ? 'primary' : '', disabled: working || !state.hasCv, onclick: () => act('letterpdf', { id: job.id, text: text.value }) }, 'Make PDF'), copyButton(() => text.value)));
    if (l?.uploaded) out.push(el('p', { class: 'dim' }, 'This is the text of your uploaded PDF.'));
    else if (!applied) out.push(el('p', { class: 'dim' }, 'Read and edit it before you send it. AI can still get things wrong.'));
  } else out.push(el('p', { class: 'dim' }, 'No cover letter was made for this job.'));
  if (l?.pages) {
    if (l.pages > 1) out.push(el('p', { class: 'mid' }, `The letter is ${l.pages} pages. One page is better.`));
    out.push(el('p', {}, el('a', { class: 'btn', href: `/letter/${job.id}`, target: '_blank' }, 'Open PDF'), ' ', el('a', { class: 'btn', href: `/letter/${job.id}`, download: `${job.files.letter}.pdf` }, 'Download PDF')), el('small', { class: 'dim' }, `${job.files.letter}.pdf`));
    out.push(el('iframe', { src: `/letter/${job.id}?${l.built}`, title: 'Cover letter preview' }));
  }
  return out;
}

function questionsView(job) {
  const writing = running(job, 'ask');
  const out = [el('p', { class: 'dim' }, 'Paste a question from the application form. The AI drafts an answer from your CV and this posting. You can then ask for changes, such as "make it shorter".')];
  if (!model()) out.push(setupRow('Answers need an AI.')); else out.push(el('p', { class: 'dim' }, how()));
  for (const c of job.chat ?? []) {
    out.push(el('div', { class: 'said' }, c.q));
    if (!c.a) { out.push(el('div', { class: 'reply dim' }, 'Writing an answer')); continue; }
    out.push(el('div', { class: 'reply' }, el('p', { class: c.personal ? 'mid' : '' }, c.a),
      c.check?.length ? el('div', { class: 'mid' }, 'Check before using:', el('ul', {}, c.check.map((x) => el('li', {}, `${x.problem}: "${x.sentence}"`)))) : null,
      c.personal ? null : copyButton(() => c.a)));
  }
  const id = `ask-${job.id}`;
  const send = async () => {
    const question = field.value;
    try { localError = ''; await post('ask', { id: job.id, model: model(), question }); typed.delete(id); field.value = ''; } catch (error) { localError = error.message; }
    await refresh();
  };
  const field = box(id, { class: 'short', 'aria-label': 'Question', placeholder: 'For example: Why do you want to work here? (max 150 words)', onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!writing) send(); } } });
  out.push(field, el('div', { class: 'row' }, el('button', { class: 'primary', disabled: writing || !state.hasCv || !model(), onclick: send }, 'Ask'),
    job.chat?.length ? el('button', { disabled: writing, onclick: () => { if (confirm('Clear the questions and answers for this job?')) act('clearchat', { id: job.id }); } }, 'Clear') : null));
  out.push(el('p', { class: 'dim' }, 'Check every answer: it goes out under your name. Questions about visa, pay or personal details are left to you.'));
  return out;
}

function detail(job, working) {
  const applied = state.statuses.includes(job.status);
  const r = job.result, s = r ?? job.before;
  const out = [el('h2', {}, job.title), el('div', { class: 'dim' }, [job.company, job.location].filter(Boolean).join(', ')),
    el('div', {}, el('span', { class: 'tag' }, job.type === 'Job' ? 'Full-time or other' : job.type), job.term ? el('span', { class: 'tag' }, job.passed ? `${job.term} (past)` : job.term) : null)];
  const row = el('div', { class: 'row' });
  if (job.deleted) row.append(el('button', { onclick: () => act('restore', { id: job.id }) }, 'Restore'));
  else {
    if (job.url) row.append(el('a', { class: `btn ${applied ? '' : 'primary'}`, href: job.url, target: '_blank', rel: 'noopener noreferrer' }, applied ? 'Open job page' : 'Apply on job page'));
    if (!applied) row.append(el('button', { disabled: working, onclick: () => {
      const saved = [job.hasJd && 'description', r && 'resume', job.letter && 'cover letter', job.chat?.some((c) => !c.personal) && 'answers'].filter(Boolean).join(', ');
      if (confirm(`Mark as applied to ${job.company}?\n\n${saved ? `This will be saved with it: ${saved}.` : 'There is no description or resume to save for this job.'}${r ? '' : '\n\nNo resume was made here.'}`)) { tab = 'applied'; selected = job.id; act('applied', { id: job.id }); }
    } }, 'I applied'));
    else row.append(el('label', { style: 'margin:0', title: 'Rejected moves the job to Deleted. Its files stay.' }, 'Status ', el('select', { onchange: (e) => act('status', { id: job.id, status: e.target.value }) }, state.statuses.map((v) => el('option', { value: v, selected: v === job.status }, v)))));
    row.append(el('button', { class: 'danger', disabled: working, onclick: () => act('delete', { id: job.id }) }, 'Delete'));
  }
  out.push(row);
  out.push(el('div', { id: 'views', role: 'group', 'aria-label': 'Parts of this job' }, Object.entries(VIEWS).map(([key, label]) => el('button', { 'aria-pressed': String(view === key), onclick: () => { view = key; render(); } },
    label + ({ resume: r, letter: job.letter, questions: job.chat?.length }[key] ? ' ✓' : '')))));
  if (view === 'letter') return [...out, ...letterView(job, working, applied)];
  if (view === 'questions') return [...out, ...questionsView(job)];
  if (view === 'resume' && !applied && !job.deleted) out.push(el('div', { class: 'row' }, el('button', { class: r ? '' : 'primary', disabled: working || !state.hasCv, onclick: () => { if (!r?.uploaded || confirm('Make a new resume here? It replaces your uploaded one for this job.')) act('tailor', { id: job.id, model: $('rewordbox')?.checked ? model() : '' }); } }, r ? 'Make resume again' : 'Make resume'),
    model() ? el('label', { style: 'margin:0' }, el('input', { id: 'rewordbox', type: 'checkbox', style: 'width:auto', checked: useAi ?? (isOnline() || model() === 'paste'), onchange: (e) => { useAi = e.target.checked; } }),
      isOnline() || model() === 'paste' ? ` Let ${isOnline() ? modelName() : 'the chat website'} choose and word the lines` : ' Let the AI on this computer reword lines (slow, usually refused by the fact check)') : el('button', { onclick: () => openAi() }, 'Set up AI (optional)')));
  if (view === 'resume' && !applied && !job.deleted && model() && model() !== 'paste' && isOnline()) out.push(el('p', { class: 'dim' }, `Your CV and this posting are sent to ${modelName()}; your address, phone and email are not. Every line is checked against cv.md.`));
  if (view === 'resume' && !job.deleted) out.push(uploadRow(job, 'resume', working, applied));
  if (view === 'resume' && !r) return [...out, el('p', { class: 'dim' }, applied ? 'No resume was made for this job.' : 'No resume yet. It picks and orders the lines of your CV for this job, on 2 pages at most. You can also upload one you made yourself.')];
  if (job.note) out.push(el('p', { class: 'mid' }, job.note));
  if (job.ai) out.push(el('p', {}, el('b', { class: FIT[job.ai.fit][1] }, `${FIT[job.ai.fit][0]}. `), job.ai.reason, el('br'), el('small', { class: 'dim' }, `Degree asked for, as the AI read it: ${job.ai.level}. Opinion of ${job.ai.model}; it can be wrong.`)));
  if (job.visa?.length) out.push(el('h3', {}, 'Work authorization: read before applying'), el('ul', {}, job.visa.map((t) => el('li', { class: 'mid' }, t))));
  if (job.flagged) out.push(el('p', { class: 'mid' }, 'This posting contains hidden text or instructions aimed at an AI. Read it carefully.'));
  if (job.history?.length) out.push(el('h3', {}, 'Progress'), el('ul', {}, job.history.map((h) => el('li', {}, `${h.date}: ${h.status}`))));
  if (job.folder) out.push(el('p', {}, el('button', { onclick: () => act('openfolder', { id: job.id }) }, 'Open saved files'), ' ', el('small', { class: 'dim' }, job.folder)));
  if (!job.deleted && !applied) {
    const number = el('input', { 'data-field': `number-${job.id}`, value: typed.get(`number-${job.id}`) ?? job.number ?? '', size: 14, placeholder: 'none found', oninput: () => typed.set(`number-${job.id}`, number.value) });
    out.push(el('div', { class: 'row' }, el('label', { style: 'margin:0' }, 'Position number ', el('span', {}, number)), el('button', { onclick: () => { typed.delete(`number-${job.id}`); act('number', { id: job.id, number: number.value }); } }, 'Save'), el('small', { class: 'dim' }, 'Used in the names of your resume and cover letter files.')));
  } else if (job.number) out.push(el('p', { class: 'dim' }, `Position number ${job.number}`));

  if (view === 'overview' && s) {
    out.push(el('h3', {}, 'ATS keyword match'));
    if (s.score == null) out.push(el('p', {}, 'No known keywords were found in this posting. Add terms from your field to local-ai/gui/keywords.txt.'));
    else {
      out.push(el('p', {}, el('span', { class: `pct ${tone(s.score)}` }, `${s.score}%`), r ? ` in this resume (your full CV: ${job.before.score}%)` : ' in your full CV', el('br'),
        el('small', { class: 'dim' }, `${s.matched.length} of ${job.keywordCount} keywords from the posting. An estimate: employers' systems score differently.${job.keywordCount < 5 ? ' Few keywords were found, so read this score loosely.' : ''}`)));
      if (s.matched.length) out.push(el('div', { class: 'chips' }, s.matched.map((k) => el('span', { class: 'has' }, k))));
      if (s.missing.length) out.push(el('p', {}, 'Not in your CV or resume. Add one to cv.md only if it is true:'), el('div', { class: 'chips' }, s.missing.map((k) => el('span', {}, k))));
    }
  }
  if (view === 'resume') {
    out.push(el('p', {}, el('span', { class: `pct ${r.score == null ? 'dim' : tone(r.score)}` }, r.score == null ? '–' : `${r.score}%`), ' ATS keyword match'));
    out.push(el('p', {}, r.checks.map((c) => el('span', { class: c.ok ? 'good' : 'bad' }, `${c.ok ? '✓' : '✗'} ${c.text}   `))));
    if (r.aiNote) out.push(el('p', { class: 'dim' }, r.aiNote));
    if (r.changes.length) out.push(el('details', { open: true }, el('summary', {}, `${r.changes.length} lines reworded by ${r.model}. Check them.`), r.changes.map((c) => el('div', { class: 'change' }, el('p', {}, c.text), el('p', { class: 'dim' }, `Your CV: ${c.original}`)))));
    if (r.refused.length) out.push(el('details', {}, el('summary', {}, `${r.refused.length} AI rewrites refused; your wording was kept`), r.refused.map((c) => el('div', { class: 'change' }, el('p', {}, c.text), el('p', { class: 'dim' }, `Reason: ${c.problem}`)))));
    if (r.leftOut.length) out.push(el('details', {}, el('summary', {}, `${r.leftOut.length} lines left out to fit 2 pages`), el('ul', {}, r.leftOut.map((t) => el('li', {}, t)))));
    out.push(el('p', {}, el('a', { class: 'btn', href: `/pdf/${job.id}`, target: '_blank' }, 'Open PDF'), ' ', el('a', { class: 'btn', href: `/pdf/${job.id}`, download: `${job.files.resume}.pdf` }, 'Download PDF')), el('small', { class: 'dim' }, `${job.files.resume}.pdf`));
    const words = el('pre', {}, 'Loading');
    out.push(el('details', { ontoggle: () => fetch(`/text/${job.id}`).then((x) => x.text()).then((t) => { words.textContent = t; }) }, el('summary', {}, 'Resume as text'), words, copyButton(() => words.textContent)));
    out.push(el('iframe', { src: `/pdf/${job.id}?${encodeURIComponent(r.built ?? r.date)}`, title: 'Resume preview' }));
    return out;
  }
  out.push(el('h3', {}, 'Job description'));
  if (job.hasJd) {
    const pre = el('pre', {}, 'Loading');
    fetch(`/jd/${job.id}`).then((x) => x.text()).then((t) => { pre.textContent = t; });
    out.push(pre);
  }
  if (!applied && !job.deleted) {
    const text = box(`jd-${job.id}`, { 'aria-label': 'Job description', placeholder: 'Paste the full job description' });
    const form = [text, el('div', { class: 'row' }, el('button', { disabled: working, onclick: () => act('describe', { id: job.id, description: text.value }) }, 'Save description'))];
    out.push(job.hasJd ? el('details', {}, el('summary', {}, 'Replace the description'), form) : el('div', {}, form));
  }
  return out;
}

function choose(id) { localStorage.setItem('model', id); useAi = null; $('model').dataset.for = ''; render(); }
$('model').onchange = (e) => { if (e.target.value === 'setup') { $('model').dataset.for = ''; renderModels(); openAi(); } else choose(e.target.value); };

// ---------- AI setup (optional) ----------
const KEYS = {
  claude: ['https://platform.claude.com/settings/keys', 'Paid by use, separate from a Claude subscription.'],
  openai: ['https://platform.openai.com/api-keys', 'Paid by use, separate from a ChatGPT subscription.'],
  gemini: ['https://aistudio.google.com/apikey', 'Has a free tier. Google may use what you send on the free tier to improve its products.'],
};
const LOCAL = [['qwen3.5:2b', 'about 3 GB, for 8 GB of memory'], ['qwen3.5:4b', 'about 4 GB, for 12 GB of memory'], ['qwen3.5:9b', 'about 7 GB, for 16 GB of memory or more'], ['gemma4:12b', 'about 8 GB, for 16 GB of memory or more'], ['qwen3.5:27b', 'about 18 GB, for 32 GB of memory or more']];
let aiShown = '', aiSaid = {}, aiBusy = '';
function openAi() { aiSaid = {}; aiShown = ''; renderAi(true); if (!$('ai').open) $('ai').showModal(); }
async function aiPost(where, action, body) {
  aiBusy = where; aiSaid = {}; renderAi();
  let ok = false;
  try { await post(action, body); ok = true; } catch (error) { aiSaid = { [where]: error.message }; }
  aiBusy = '';
  await refresh();
  return ok;
}
function renderAi(opening) {
  if (!opening && !$('ai').open) return;
  const key = JSON.stringify([state.ai, model(), aiSaid, aiBusy, state.tasks.find((t) => t.kind === 'pull')?.step]);
  if (key === aiShown) return;
  aiShown = key;
  const said = (where) => (aiSaid[where] ? el('p', { class: 'bad', role: 'alert' }, aiSaid[where]) : null);
  const use = (id) => (model() === id ? el('span', { class: 'good' }, 'In use') : el('button', { onclick: () => choose(id) }, 'Use this'));
  $('ai-online').replaceChildren(...Object.entries(state.ai.services).map(([id, s]) => {
    const field = el('input', { type: 'password', 'data-ai': id, autocomplete: 'off', placeholder: `${s.name} API key`, 'aria-label': `${s.name} API key`, onkeydown: (e) => { if (e.key === 'Enter') connectKey(); } });
    field.value = document.querySelector(`[data-ai="${id}"]`)?.value ?? '';
    const connectKey = async () => { if (await aiPost(id, 'aikey', { service: id, key: field.value })) choose(id); };
    return el('section', {}, el('h3', {}, s.name), s.connected
      ? el('div', { class: 'row' }, use(id), el('select', { 'aria-label': `${s.name} model`, onchange: (e) => aiPost(id, 'aimodel', { service: id, model: e.target.value }) }, s.models.map((m) => el('option', { value: m.id, selected: m.id === s.model }, m.name))),
        el('button', { onclick: () => { if (confirm(`Remove the ${s.name} key from this computer?`)) aiPost(id, 'aioff', { service: id }); } }, 'Remove key'))
      : el('div', { class: 'row' }, field, el('button', { disabled: Boolean(aiBusy), onclick: connectKey }, aiBusy === id ? 'Checking' : 'Connect'), el('a', { class: 'btn', href: KEYS[id][0], target: '_blank', rel: 'noopener noreferrer' }, 'Get a key')),
    el('small', { class: 'dim' }, KEYS[id][1]), said(id));
  }));
  $('ai-paste').replaceChildren(use('paste'));
  const { local, installed, memory } = state.ai, pull = state.tasks.find((t) => t.kind === 'pull');
  const pick = el('select', { 'aria-label': 'Model to download' }, LOCAL.filter(([m]) => !local?.includes(m)).map(([m, about]) => el('option', { value: m }, `${m}: ${about}`)), el('option', { value: 'other' }, 'Another model by name…'));
  $('ai-local').replaceChildren(...[
    local ? el('p', { class: 'dim' }, `Ollama is running. This computer has ${memory} GB of memory.`)
      : installed ? el('div', { class: 'row' }, 'Ollama is installed but not running.', el('button', { onclick: () => aiPost('local', 'startollama') }, 'Start Ollama'))
        : el('div', { class: 'row' }, el('a', { class: 'btn', href: 'https://ollama.com/download', target: '_blank', rel: 'noopener noreferrer' }, 'Get Ollama'), el('small', { class: 'dim' }, 'Install it from its page, open it once, then come back here to download a model.')),
    ...(local ?? []).map((m) => el('div', { class: 'row' }, m, use(m))),
    pull ? el('div', { class: 'row' }, el('span', { role: 'status' }, `${pull.label}: ${pull.step}`), el('button', { onclick: () => act('stop', { lane: 'download' }) }, 'Stop'))
      : local ? el('div', { class: 'row' }, pick, el('button', { onclick: () => { const name = pick.value === 'other' ? prompt('Name of the model, as shown on ollama.com/library:') : pick.value; if (name) aiPost('local', 'pull', { model: name }); } }, 'Download')) : null,
    said('local') ?? (state.error?.text.startsWith('Downloading') ? el('p', { class: 'bad' }, state.error.text) : null)].filter(Boolean));
}
$('ai-none').onclick = () => { choose(''); $('ai').close(); };
$('ai-close').onclick = () => $('ai').close();

// ---------- a chat website, by copy and paste ----------
let pasteShown = '', pasteLater = '';
function renderPaste() {
  const wait = state.pasting[0], dialog = $('paste');
  if (!wait) { if (dialog.open) dialog.close(); pasteShown = pasteLater = ''; return; }
  if (pasteShown !== wait.id) {
    pasteShown = wait.id;
    $('paste-title').textContent = wait.title;
    $('paste-text').value = ''; $('paste-error').textContent = '';
    const copy = copyButton(() => wait.prompt);
    copy.className = 'primary';
    $('paste-copy').replaceChildren(copy, ...[['ChatGPT', 'https://chatgpt.com/'], ['Claude', 'https://claude.ai/new'], ['Gemini', 'https://gemini.google.com/app']].map(([name, href]) => el('a', { class: 'btn', href, target: '_blank', rel: 'noopener noreferrer' }, `Open ${name}`)));
  }
  if (!dialog.open && pasteLater !== wait.id && !document.querySelector('dialog[open]')) dialog.showModal();
}
$('paste').oncancel = () => { pasteLater = pasteShown; };
$('paste-later').onclick = () => { pasteLater = pasteShown; $('paste').close(); };
$('paste-use').onclick = async () => {
  try { $('paste-error').textContent = ''; await post('pasted', { id: pasteShown, text: $('paste-text').value }); $('paste').close(); } catch (error) { $('paste-error').textContent = error.message; }
  refresh();
};
$('scan').onclick = () => act('scan');
$('wide').onclick = () => act('wide');
$('rank').onclick = () => { if (!isOnline() || confirm(`Send up to 25 of these postings, with your CV summary, skills and education, to ${modelName()}? Each posting is one request.`)) act('rank', { model: model(), ids: visibleIds }); };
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
