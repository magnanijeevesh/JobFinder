/**
 * The optional AI: Claude, ChatGPT or Gemini with the user's own key, a chat
 * website by copy and paste, or a model on this computer through Ollama.
 * Nothing is sent to an online service unless the user chose it.
 *
 * Keys are kept outside the JobFinder folder, because that folder may be
 * synced or shared. They are never sent to the page.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export class AiError extends Error {}

const FILE = process.env.JOBFINDER_AI_SETTINGS
  || (process.platform === 'win32' ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'JobFinder', 'ai.json')
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support', 'JobFinder', 'ai.json') : join(homedir(), '.config', 'jobfinder', 'ai.json'));
let saved = {};
try { saved = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {}; } catch { /* unreadable: connect again */ }
function store() {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(saved, null, 2), { mode: 0o600 });
}

async function call(service, url, headers, body, signal) {
  for (let attempt = 1; ; attempt++) {
    let res, text;
    try {
      res = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'error', headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(body ? 280_000 : 30_000), ...(signal ? [signal] : [])]) });
      text = await res.text();
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new AiError(error.name === 'TimeoutError' ? `${service} did not answer in time. Try again.` : `${service} could not be reached. Check your internet connection.`);
    }
    let json;
    try { json = JSON.parse(text); } catch { json = {}; }
    if (res.ok) return json;
    if (res.status >= 500 && attempt < 3) { await new Promise((next) => setTimeout(next, attempt * 3000)); signal?.throwIfAborted(); continue; }
    const said = String(json.error?.message ?? '').slice(0, 300);
    if (res.status === 401 || /API_KEY_INVALID/.test(text)) throw new AiError(`${service} did not accept the key. Copy it again from the key page.`);
    if (res.status === 429 || /credit balance|billing|quota/i.test(said)) throw new AiError(`${service} says your limit or credit is used up. Check billing on its website, or wait and try again. ${said}`.trim());
    throw new AiError(`${service} answered with an error (${res.status}). ${said}`.trim());
  }
}

const SERVICES = {
  claude: {
    name: 'Claude', preferred: ['claude-opus-5-6'],
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2026-10-21' }),
    async list(key) {
      const { data = [] } = await call('Claude', 'https://api.anthropic.com/v1/models?limit=100', this.headers(key));
      return data.map((m) => ({ id: m.id, name: m.display_name || m.id }));
    },
    async chat(key, model, { system, messages, schema }, signal) {
      const out = await call('Claude', 'https://api.anthropic.com/v1/messages', this.headers(key),
        { model, max_tokens: 16000, system, messages, ...(schema ? { output_config: { format: { type: 'json_schema', schema } } } : {}) }, signal);
      if (out.stop_reason === 'refusal') throw new AiError('Claude declined to answer this one. Try another model.');
      if (out.stop_reason !== 'end_turn') throw new AiError('Claude did not finish its answer. Try again.');
      return (out.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    },
  },
  openai: {
    name: 'ChatGPT', preferred: ['gpt-6.3-astra'],
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    async list(key) {
      const { data = [] } = await call('ChatGPT', 'https://api.openai.com/v1/models', this.headers(key));
      return data.filter((m) => /^gpt-\d/.test(m.id) && !/audio|realtime|transcribe|tts|image|search|codex|instruct|cyber|\d{4}-\d\d-\d\d|-\d{4}$/.test(m.id))
        .sort((a, b) => b.created - a.created).slice(0, 25).map((m) => ({ id: m.id, name: m.id }));
    },
    async chat(key, model, { system, messages, schema }, signal) {
      const out = await call('ChatGPT', 'https://api.openai.com/v1/responses', this.headers(key),
        { model, store: false, max_output_tokens: 16000, instructions: system, input: messages, ...(schema ? { text: { format: { type: 'json_schema', name: 'answer', strict: true, schema } } } : {}) }, signal);
      const parts = (out.output ?? []).filter((x) => x.type === 'message').flatMap((x) => x.content ?? []);
      if (parts.some((p) => p.type === 'refusal')) throw new AiError('ChatGPT declined to answer this one. Try another model.');
      if (out.status !== 'completed') throw new AiError('ChatGPT did not finish its answer. Try again.');
      return parts.filter((p) => p.type === 'output_text').map((p) => p.text).join('');
    },
  },
  gemini: {
    name: 'Gemini', preferred: ['gemini-helium', 'gemini-3.8-flash', 'gemini-flash-latest'],
    headers: (key) => ({ 'x-goog-api-key': key }),
    async list(key) {
      const { models = [] } = await call('Gemini', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', this.headers(key));
      return models.map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name, methods: m.supportedGenerationMethods ?? [] }))
        .filter((m) => m.methods.includes('generateContent') && /^gemini-/.test(m.id) && !/image|tts|audio|live|embedding|robotics|computer|-\d{3}$/.test(m.id))
        .map(({ id, name }) => ({ id, name }));
    },
    async chat(key, model, { system, messages, schema }, signal) {
      const out = await call('Gemini', `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, this.headers(key), {
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: 16000, ...(schema ? { responseMimeType: 'application/json', responseJsonSchema: schema } : {}) },
      }, signal);
      const answer = out.candidates?.[0];
      if (answer?.finishReason === 'MAX_TOKENS') throw new AiError('Gemini did not finish its answer. Try again.');
      const text = (answer?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      if (!text || (answer.finishReason && answer.finishReason !== 'STOP')) throw new AiError('Gemini declined to answer this one. Try another model.');
      return text;
    },
  },
};

const service = (id) => { if (!Object.hasOwn(SERVICES, id)) throw new AiError('Choose Claude, ChatGPT or Gemini.'); return SERVICES[id]; };
/** "claude" for a connected service, "paste" for a chat website; anything else is an Ollama model. */
export const isOnline = (choice) => Object.hasOwn(SERVICES, choice);
/** Models strong enough for longer instructions and a second round of corrections. */
export const isStrong = (choice) => choice === 'paste' || isOnline(choice);

export async function connect(id, key) {
  const s = service(id);
  if (!/^[\x21-\x7e]{10,400}$/.test(key)) throw new AiError('That does not look like a key. Copy the whole key from the key page.');
  const models = await s.list(key);
  if (!models.length) throw new AiError(`${s.name} accepted the key but offers no models for it.`);
  const before = saved[id]?.model;
  const model = [before, ...s.preferred].find((m) => models.some((x) => x.id === m)) ?? models[0].id;
  saved[id] = { key, model, models };
  store();
}
export function chooseModel(id, model) {
  service(id);
  if (!saved[id]?.models.some((m) => m.id === model)) throw new AiError('That model is not available with your key.');
  saved[id].model = model;
  store();
}
export function disconnect(id) { service(id); delete saved[id]; store(); }
/** What the page may know: never the key. */
export const services = () => Object.fromEntries(Object.entries(SERVICES).map(([id, s]) => [id, { name: s.name, connected: Boolean(saved[id]), model: saved[id]?.model ?? '', models: saved[id]?.models ?? [] }]));

// ---------- Ollama ----------
/** Plain http: fetch() gives up after 5 minutes of silent prompt reading. `onLine` reads a streamed answer. */
export function ollama(base, path, body, signal, onLine) {
  return new Promise((done, fail) => {
    const req = http.request(new URL(path, base), { method: body ? 'POST' : 'GET', signal, headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('error', fail);
      res.setEncoding('utf8').on('data', (d) => {
        text += d;
        if (onLine && res.statusCode === 200) { const lines = text.split('\n'); text = lines.pop(); for (const l of lines) if (l.trim()) { try { onLine(JSON.parse(l)); } catch { /* not a full line */ } } }
      }).on('end', () => {
        if (onLine && res.statusCode === 200) return done();
        try {
          const json = JSON.parse(text);
          if (res.statusCode !== 200) fail(new AiError(json.error || `Ollama answered ${res.statusCode}`));
          else done(json);
        } catch { fail(new AiError('Ollama sent an unreadable answer')); }
      });
    });
    req.on('error', fail);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

/** Ask the chosen AI. `ask.paste(prompt)` gets the reply from a person; `ask.local` holds Ollama's options. */
export async function chat(choice, ask, signal) {
  if (choice === 'paste') {
    const talk = ask.messages.map((m) => (ask.messages.length > 1 ? `${m.role === 'assistant' ? 'YOUR EARLIER ANSWER' : 'REQUEST'}\n` : '') + m.content).join('\n\n');
    return ask.paste(`${ask.system}\n\n${talk}${ask.schema ? '\n\nReply with the JSON only, in one code block.' : '\n\nReply with the text only, without comments before or after it.'}`);
  }
  if (isOnline(choice)) {
    const own = saved[choice];
    if (!own) throw new AiError(`${SERVICES[choice].name} is not connected. Open AI setup.`);
    return SERVICES[choice].chat(own.key, own.model, ask, signal);
  }
  const { base, ...options } = ask.local;
  const out = await ollama(base, '/api/chat', {
    model: choice, stream: false, think: false, keep_alive: '2m', messages: [{ role: 'system', content: ask.system }, ...ask.messages],
    ...(ask.schema ? { format: ask.schema } : {}), options,
  }, signal);
  return out.message.content;
}
/** The JSON in an answer, also when a chat website put words or a code block around it. */
export function readJson(text) {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  try { return JSON.parse(text.slice(from, to + 1)); } catch { throw new AiError('The AI reply is not in the expected form. Try again, and copy the whole reply.'); }
}
