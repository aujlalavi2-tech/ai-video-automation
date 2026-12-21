// ============================================================
// Stage 2 - shared library (no npm packages needed, Node 20+)
// Used by: stage2_generate.mjs, stage2_validate.mjs, stage2_selftest.mjs
// ============================================================
import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA_VERSION = '1.0';

// Free Gemini models (checked Dec 2026 from several sources; Google changes
// these often, so they can be overridden with the GEMINI_MODELS setting).
export const DEFAULT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.1-flash-lite'];
export const BEST_QUALITY_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];

// ---------- languages ----------
// wordsPerSecond is only an ESTIMATE of narration speed. Stage 3 will replace
// it with the real length of the generated voice audio.
export const LANGUAGES = {
  hindi: { code: 'hi-IN', short: 'hi', label: 'Hindi', script: 'Devanagari', scriptRe: /\p{Script=Devanagari}/u, minRatio: 0.6, wordsPerSecond: 2.2 },
  punjabi: { code: 'pa-IN', short: 'pa', label: 'Punjabi', script: 'Gurmukhi', scriptRe: /\p{Script=Gurmukhi}/u, minRatio: 0.6, wordsPerSecond: 2.1 },
  english: { code: 'en-IN', short: 'en', label: 'English', script: 'Latin', scriptRe: /\p{Script=Latin}/u, minRatio: 0.85, wordsPerSecond: 2.5 },
};

const LANGUAGE_RULES = {
  hindi:
    'Write narration, scene titles, on_screen_text, title and logline in HINDI using Devanagari script ONLY (no Roman letters, no Hinglish; short abbreviations like AI are allowed). Use natural, spoken, conversational Hindi that sounds good when read aloud by a narrator. Prefer simple everyday words over heavy Sanskritised vocabulary. Write years and numbers as digits.',
  punjabi:
    'Write narration, scene titles, on_screen_text, title and logline in PUNJABI using Gurmukhi script ONLY (no Shahmukhi, no Roman letters; short abbreviations like AI are allowed). Use natural, spoken, standard Indian Punjabi that sounds good when read aloud by a narrator. Write years and numbers as digits.',
  english:
    'Write narration, scene titles, on_screen_text, title and logline in clear, simple ENGLISH suited to an Indian YouTube audience, easy to follow when heard aloud. Write years and numbers as digits.',
};

// ---------- video formats ----------
export const FORMATS = {
  documentary:
    'Cinematic documentary. Observational, evidence-driven narration with concrete details, building tension and curiosity. Calm authority, vivid imagery.',
  historical:
    'Historical storytelling. Mostly chronological. Explain causes and consequences, bring people and places to life, and be very careful with dates and names. Say clearly when historians disagree.',
  educational:
    'Educational explainer. Explain step by step in simple language, use everyday examples and analogies, check understanding along the way and end with a short recap.',
  political:
    'Political explainer. Strictly balanced and neutral: present the facts with context and the main viewpoints fairly. Do not endorse or attack any party, leader or candidate, do not tell people how to vote, avoid loaded language and unverified claims about living people.',
  storytelling:
    'Narrative storytelling. A clear story arc with characters, emotion, rising suspense, a turning point and a satisfying ending. Show, do not lecture.',
};

// ---------- allowed values (the "vocabulary" later stages will understand) ----------
export const SCENE_TYPES = ['hook', 'intro', 'body', 'outro'];
export const VISUAL_TYPES = ['stock_footage', 'stock_image', 'historical_image', 'animated_map', 'chart', 'infographic', 'character_animation', 'kinetic_text', 'ai_image'];
export const NEEDS_SEARCH_QUERIES = ['stock_footage', 'stock_image', 'historical_image', 'ai_image'];
export const CAMERAS = ['static', 'slow_zoom_in', 'slow_zoom_out', 'pan_left', 'pan_right', 'fast_push_in', 'parallax'];
export const TRANSITIONS = ['cut', 'fade', 'crossfade', 'slide', 'wipe', 'zoom'];
export const MOTION_KINDS = ['kinetic_text', 'lower_third', 'counter', 'bar_chart', 'line_chart', 'pie_chart', 'map_highlight', 'timeline', 'icon_pop', 'quote_card'];
export const EXPRESSIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'thoughtful', 'serious', 'determined', 'worried'];
export const GESTURES = ['idle', 'talking', 'pointing', 'waving', 'walking', 'arms_crossed', 'thinking', 'celebrating'];
export const NARRATION_STYLES = ['calm', 'dramatic', 'suspenseful', 'energetic', 'warm', 'serious', 'mysterious'];
export const MUSIC_MOODS = ['none', 'calm', 'epic', 'tense', 'mysterious', 'uplifting', 'sad', 'inspiring', 'dramatic'];
export const STATUSES = ['draft', 'approved'];

// ---------- small helpers ----------
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const arr = (v) => (Array.isArray(v) ? v : []);
export const str = (v, max = 2000) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const round1 = (n) => Math.round(n * 10) / 10;

export function countWords(text) {
  const t = String(text ?? '').trim();
  return t ? t.split(/\s+/).filter(Boolean).length : 0;
}

export function estimateSeconds(text, langKey, pauseAfter = 0) {
  const wps = (LANGUAGES[langKey] || LANGUAGES.english).wordsPerSecond;
  return round1(countWords(text) / wps + 0.6 + (Number(pauseAfter) || 0));
}

// Share (0..1) of letters that are written in the expected script.
export function scriptRatio(text, langKey) {
  const re = (LANGUAGES[langKey] || LANGUAGES.english).scriptRe;
  let total = 0;
  let hit = 0;
  for (const ch of String(text ?? '')) {
    if (/[\p{L}\p{M}]/u.test(ch)) {
      total++;
      if (re.test(ch)) hit++;
    }
  }
  return total === 0 ? 0 : hit / total;
}

function enumPick(value, allowed, fallback, notes, label) {
  const s = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (allowed.includes(s)) return s;
  notes.push(`${label}: "${str(value, 40)}" is not allowed, used "${fallback}"`);
  return fallback;
}

// ---------- errors ----------
export class LLMError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'LLMError';
    this.kind = kind; // AUTH, USAGE_LIMIT, DAILY_QUOTA, RATE_LIMIT, SERVER, NETWORK, NOT_FOUND, BAD_REQUEST, BLOCKED, TRUNCATED, BAD_JSON, BAD_CONTENT, ALL_FAILED
    Object.assign(this, extra);
  }
}

export function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (s && String(s).length >= 8) out = out.split(String(s)).join('***');
  }
  return out;
}

// ============================================================
// Scene normalising (used when the AI answers: fixes small mistakes)
// ============================================================
function normalizeMotion(m, notes) {
  if (!m || typeof m !== 'object') return null;
  const out = {
    kind: enumPick(m.kind, MOTION_KINDS, 'kinetic_text', notes, 'motion_graphics.kind'),
    text: str(m.text, 160),
    details: str(m.details, 400),
  };
  if (m.data && Array.isArray(m.data.labels) && Array.isArray(m.data.values)) {
    const labels = m.data.labels.map((x) => str(x, 60));
    const values = m.data.values.map((x) => Number(x));
    if (labels.length > 0 && labels.length === values.length && values.every(Number.isFinite)) {
      out.data = { labels, values, unit: str(m.data.unit, 30) };
    } else {
      notes.push('motion_graphics.data dropped (labels and values did not match)');
    }
  }
  return out;
}

function normalizeCharacter(c, notes) {
  if (!c || typeof c !== 'object') return null;
  const role = str(c.role, 100);
  if (!role) return null;
  return {
    role,
    outfit_or_era: str(c.outfit_or_era, 120),
    expression: enumPick(c.expression, EXPRESSIONS, 'neutral', notes, 'character.expression'),
    gesture: enumPick(c.gesture, GESTURES, 'talking', notes, 'character.gesture'),
  };
}

export function normalizeScene(raw, plan, langKey) {
  const notes = [];
  const r = raw && typeof raw === 'object' ? raw : {};
  const v = r.visual && typeof r.visual === 'object' ? r.visual : {};
  const a = r.animation && typeof r.animation === 'object' ? r.animation : {};
  const au = r.audio && typeof r.audio === 'object' ? r.audio : {};
  const scene = {
    id: plan.id,
    type: plan.type,
    title: str(r.title, 140) || `Scene ${plan.id}`,
    narration: str(r.narration, 3500),
    on_screen_text: str(r.on_screen_text, 140),
    visual: {
      type: enumPick(v.type, VISUAL_TYPES, 'stock_footage', notes, 'visual.type'),
      description: str(v.description, 700),
      search_queries_en: arr(v.search_queries_en).map((x) => str(x, 80)).filter(Boolean).slice(0, 4),
    },
    animation: {
      camera: enumPick(a.camera, CAMERAS, 'slow_zoom_in', notes, 'animation.camera'),
      transition_in: enumPick(a.transition_in, TRANSITIONS, 'crossfade', notes, 'animation.transition_in'),
      motion_graphics: arr(a.motion_graphics).slice(0, 5).map((m) => normalizeMotion(m, notes)).filter(Boolean),
      character: normalizeCharacter(a.character, notes),
    },
    audio: {
      narration_style: enumPick(au.narration_style, NARRATION_STYLES, 'calm', notes, 'audio.narration_style'),
      music_mood: enumPick(au.music_mood, MUSIC_MOODS, 'calm', notes, 'audio.music_mood'),
      sfx: arr(au.sfx).map((x) => str(x, 60)).filter(Boolean).slice(0, 5),
      pause_after_seconds: clamp(Number(au.pause_after_seconds) || 0, 0, 3),
    },
    facts_to_verify: arr(r.facts_to_verify).map((x) => str(x, 300)).filter(Boolean).slice(0, 8),
  };
  scene.estimated_duration_seconds = estimateSeconds(scene.narration, langKey, scene.audio.pause_after_seconds);
  return { scene, notes };
}

export function refreshDurations(script) {
  const langKey = script.meta.language;
  let total = 0;
  for (const s of script.scenes) {
    s.estimated_duration_seconds = estimateSeconds(s.narration, langKey, s.audio?.pause_after_seconds);
    total += s.estimated_duration_seconds;
  }
  script.meta.estimated_total_seconds = round1(total);
  script.meta.scene_count = script.scenes.length;
  script.meta.narration_word_count = script.scenes.reduce((n, s) => n + countWords(s.narration), 0);
  return script;
}

// ============================================================
// Strict validation (used for the finished script AND after you edit it)
// ============================================================
export function validateScript(script, opts = {}) {
  const strictLanguage = !!opts.strictLanguage;
  const errors = [];
  const warnings = [];
  const E = (m) => errors.push(m);
  const W = (m) => warnings.push(m);
  const result = () => ({ errors, warnings, totalSeconds, perScene });
  let totalSeconds = 0;
  const perScene = [];

  if (!script || typeof script !== 'object' || Array.isArray(script)) {
    E('The file is not a JSON object.');
    return result();
  }
  if (script.schema_version !== SCHEMA_VERSION) E(`schema_version must be "${SCHEMA_VERSION}".`);
  const meta = script.meta && typeof script.meta === 'object' ? script.meta : {};
  if (!script.meta) E('"meta" section is missing.');
  const langKey = meta.language;
  if (!LANGUAGES[langKey]) E(`meta.language must be one of: ${Object.keys(LANGUAGES).join(', ')}.`);
  if (!FORMATS[meta.format]) E(`meta.format must be one of: ${Object.keys(FORMATS).join(', ')}.`);
  if (!str(meta.topic)) E('meta.topic is empty.');
  if (!str(meta.title)) E('meta.title is empty.');
  if (!STATUSES.includes(meta.status)) E(`meta.status must be "draft" or "approved".`);
  if (!(Number(meta.target_duration_seconds) > 0)) E('meta.target_duration_seconds must be a number above 0.');

  const scenes = script.scenes;
  if (!Array.isArray(scenes) || scenes.length < 3) {
    E('"scenes" must be a list with at least 3 scenes.');
    return result();
  }
  if (scenes[0]?.type !== 'hook') E('The first scene must have type "hook".');
  if (scenes[1]?.type !== 'intro') E('The second scene must have type "intro".');
  if (scenes[scenes.length - 1]?.type !== 'outro') E('The last scene must have type "outro".');

  scenes.forEach((s, i) => {
    const L = `Scene ${s && s.id !== undefined ? s.id : i + 1}`;
    if (!s || typeof s !== 'object') {
      E(`${L}: is not an object.`);
      return;
    }
    if (s.id !== i + 1) E(`${L}: id should be ${i + 1} (ids must be 1, 2, 3 ... in order).`);
    if (!SCENE_TYPES.includes(s.type)) E(`${L}: type must be one of ${SCENE_TYPES.join(', ')}.`);
    else if (s.type !== 'body' && i > 1 && i < scenes.length - 1) W(`${L}: type "${s.type}" is unusual in the middle of the video.`);
    if (!str(s.title)) E(`${L}: title is empty.`);

    const words = countWords(s.narration);
    if (words < 5) E(`${L}: narration is too short or empty (needs at least 5 words).`);
    if (words > 400) W(`${L}: narration is very long (${words} words). Consider splitting it into two scenes.`);
    if (typeof s.on_screen_text !== 'string') E(`${L}: on_screen_text must be text (it can be empty "").`);
    else if (countWords(s.on_screen_text) > 12) W(`${L}: on_screen_text is long; keep it under about 8 words.`);

    if (LANGUAGES[langKey] && words >= 5) {
      const ratio = scriptRatio(s.narration, langKey);
      const need = LANGUAGES[langKey].minRatio;
      if (ratio < need) {
        const msg = `${L}: narration is only ${Math.round(ratio * 100)}% ${LANGUAGES[langKey].script} script. Expected mostly ${LANGUAGES[langKey].script}.`;
        strictLanguage ? E(msg) : W(msg);
      }
    }

    const v = s.visual;
    if (!v || typeof v !== 'object') E(`${L}: visual section is missing.`);
    else {
      if (!VISUAL_TYPES.includes(v.type)) E(`${L}: visual.type must be one of ${VISUAL_TYPES.join(', ')}.`);
      if (!str(v.description)) E(`${L}: visual.description is empty.`);
      if (!Array.isArray(v.search_queries_en)) E(`${L}: visual.search_queries_en must be a list.`);
      else if (NEEDS_SEARCH_QUERIES.includes(v.type) && v.search_queries_en.filter((q) => str(q)).length === 0) {
        E(`${L}: visual.type "${v.type}" needs at least one English search query in visual.search_queries_en.`);
      }
    }

    const a = s.animation;
    if (!a || typeof a !== 'object') E(`${L}: animation section is missing.`);
    else {
      if (!CAMERAS.includes(a.camera)) E(`${L}: animation.camera must be one of ${CAMERAS.join(', ')}.`);
      if (!TRANSITIONS.includes(a.transition_in)) E(`${L}: animation.transition_in must be one of ${TRANSITIONS.join(', ')}.`);
      if (!Array.isArray(a.motion_graphics)) E(`${L}: animation.motion_graphics must be a list (can be empty []).`);
      else {
        a.motion_graphics.forEach((m, j) => {
          const ML = `${L}, motion graphic ${j + 1}`;
          if (!m || typeof m !== 'object') return E(`${ML}: is not an object.`);
          if (!MOTION_KINDS.includes(m.kind)) E(`${ML}: kind must be one of ${MOTION_KINDS.join(', ')}.`);
          if (m.data !== undefined) {
            const d = m.data;
            if (!d || !Array.isArray(d.labels) || !Array.isArray(d.values)) E(`${ML}: data needs "labels" and "values" lists.`);
            else if (d.labels.length !== d.values.length || d.labels.length === 0) E(`${ML}: data labels and values must have the same (non-zero) length.`);
            else if (!d.values.every((x) => typeof x === 'number' && Number.isFinite(x))) E(`${ML}: data values must all be numbers.`);
          }
        });
      }
      if (a.character !== null && a.character !== undefined) {
        const c = a.character;
        if (typeof c !== 'object') E(`${L}: animation.character must be null or an object.`);
        else {
          if (!str(c.role)) E(`${L}: character.role is empty.`);
          if (!EXPRESSIONS.includes(c.expression)) E(`${L}: character.expression must be one of ${EXPRESSIONS.join(', ')}.`);
          if (!GESTURES.includes(c.gesture)) E(`${L}: character.gesture must be one of ${GESTURES.join(', ')}.`);
        }
      }
    }

    const au = s.audio;
    if (!au || typeof au !== 'object') E(`${L}: audio section is missing.`);
    else {
      if (!NARRATION_STYLES.includes(au.narration_style)) E(`${L}: audio.narration_style must be one of ${NARRATION_STYLES.join(', ')}.`);
      if (!MUSIC_MOODS.includes(au.music_mood)) E(`${L}: audio.music_mood must be one of ${MUSIC_MOODS.join(', ')}.`);
      if (!Array.isArray(au.sfx)) E(`${L}: audio.sfx must be a list (can be empty []).`);
      if (typeof au.pause_after_seconds !== 'number' || au.pause_after_seconds < 0 || au.pause_after_seconds > 5) E(`${L}: audio.pause_after_seconds must be a number from 0 to 5.`);
    }
    if (!Array.isArray(s.facts_to_verify)) E(`${L}: facts_to_verify must be a list (can be empty []).`);

    const secs = LANGUAGES[langKey] ? estimateSeconds(s.narration, langKey, au?.pause_after_seconds) : 0;
    totalSeconds += secs;
    perScene.push({ id: s.id ?? i + 1, type: s.type, title: str(s.title, 60), words, seconds: secs });
    if (secs && (secs < 3 || secs > 35)) W(`${L}: estimated length is ${secs}s. Scenes work best between 5 and 25 seconds.`);
  });

  totalSeconds = round1(totalSeconds);
  const target = Number(meta.target_duration_seconds);
  if (target > 0 && totalSeconds > 0) {
    const ratio = totalSeconds / target;
    if (ratio < 0.7 || ratio > 1.3) {
      W(`Estimated total length is ${Math.round(totalSeconds)}s but the target was ${Math.round(target)}s.`);
    }
  }
  return result();
}

// ============================================================
// Readable version of the script for your phone
// ============================================================
function fmtTime(sec) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function scriptToMarkdown(script) {
  const m = script.meta;
  const L = [];
  L.push(`# ${m.title}`, '');
  if (m.logline) L.push(`_${m.logline}_`, '');
  L.push(
    `- Topic: ${m.topic}`,
    `- Language: ${m.language} (${m.language_code})  |  Format: ${m.format}`,
    `- Estimated length: about ${fmtTime(m.estimated_total_seconds)} (target ${fmtTime(m.target_duration_seconds)})  |  Scenes: ${m.scene_count}`,
    `- Status: **${m.status}**${m.mock ? '  (TEST MODE: fake text, no AI was used)' : ''}`,
    '',
    '> To change anything: open `script.json`, tap the pencil icon, edit the text and commit.',
    '> When you are happy, change `"status": "draft"` to `"status": "approved"`.',
    '> Length shown here is an estimate from the word count. Stage 3 will measure the real voice length.',
    ''
  );
  for (const s of script.scenes) {
    L.push(`## Scene ${s.id}: ${s.title}  (${s.type}, about ${Math.round(s.estimated_duration_seconds)}s)`, '');
    L.push(`**Narration** (${s.audio.narration_style}):`, '', s.narration, '');
    if (s.on_screen_text) L.push(`**On-screen text:** ${s.on_screen_text}`, '');
    L.push(`**Visual (${s.visual.type}):** ${s.visual.description}`);
    if (s.visual.search_queries_en.length) L.push(`Search: ${s.visual.search_queries_en.join(' / ')}`);
    L.push('');
    const mg = s.animation.motion_graphics.map((g) => `${g.kind}${g.text ? ` "${g.text}"` : ''}${g.data ? ` [${g.data.labels.join(', ')}]` : ''}`);
    L.push(`**Animation:** camera ${s.animation.camera}, transition ${s.animation.transition_in}${mg.length ? `, graphics: ${mg.join('; ')}` : ''}`);
    if (s.animation.character) {
      const c = s.animation.character;
      L.push(`**Character:** ${c.role}${c.outfit_or_era ? ` (${c.outfit_or_era})` : ''}, ${c.expression}, ${c.gesture}`);
    }
    L.push(`**Audio:** music ${s.audio.music_mood}${s.audio.sfx.length ? `, sound effects: ${s.audio.sfx.join(', ')}` : ''}`);
    if (s.facts_to_verify.length) L.push('', '**Please fact-check:**', ...s.facts_to_verify.map((f) => `- ${f}`));
    L.push('');
  }
  return L.join('\n');
}

// ============================================================
// Usage guard: our own daily safety limit (NOT Google's real quota,
// which is only visible inside Google AI Studio)
// ============================================================
export function pacificDate(d = new Date()) {
  // Google's daily free quotas reset around midnight Pacific time.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export class UsageGuard {
  constructor(file, maxPerDay, now = () => new Date()) {
    this.file = file;
    this.max = maxPerDay;
    this.now = now;
    this.data = { days: {} };
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && typeof j.days === 'object') this.data = j;
    } catch {
      /* first run: file does not exist yet */
    }
  }
  today() {
    const key = pacificDate(this.now());
    if (!this.data.days[key]) this.data.days[key] = { requests: 0, errors: 0, by_model: {} };
    return this.data.days[key];
  }
  used() {
    return this.today().requests;
  }
  beforeRequest(model) {
    const d = this.today();
    if (d.requests >= this.max) {
      throw new LLMError('USAGE_LIMIT', `Daily safety limit reached: ${d.requests} of ${this.max} requests used today (Pacific-time day).`);
    }
    d.requests += 1;
    d.by_model[model] = (d.by_model[model] || 0) + 1;
    this.save();
  }
  noteError() {
    this.today().errors += 1;
    this.save();
  }
  save() {
    const keys = Object.keys(this.data.days).sort();
    while (keys.length > 14) delete this.data.days[keys.shift()];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2) + '\n');
  }
}

// ============================================================
// AI client (Gemini, with retries, model fallback and safety limits)
// ============================================================
export function parseJsonLoose(text) {
  let t = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(t);
  } catch {
    /* try to cut out the JSON part */
  }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      return JSON.parse(t.slice(a, b + 1));
    } catch {
      /* fall through */
    }
  }
  throw new LLMError('BAD_JSON', 'The AI reply was not valid JSON.');
}

function parseRetryDelayMs(body, headers) {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body || '');
  if (m) return Math.min(90000, Math.ceil(Number(m[1]) * 1000) + 1000);
  const h = headers?.get?.('retry-after');
  if (h && Number(h) > 0) return Math.min(90000, Number(h) * 1000);
  return null;
}

export function classifyHttpError(status, body, headers, secrets = []) {
  let msg = '';
  try {
    msg = JSON.parse(body)?.error?.message || '';
  } catch {
    /* body is not JSON */
  }
  msg = redact(msg || String(body).slice(0, 300), secrets);
  const detail = `HTTP ${status}: ${msg}`;
  if (status === 401 || status === 403) return new LLMError('AUTH', detail);
  if (status === 400 && /api key|API_KEY_INVALID|expired/i.test(body)) return new LLMError('AUTH', detail);
  if (status === 404) return new LLMError('NOT_FOUND', detail);
  if (status === 429) {
    if (/perday|per day|daily|limit:\s*0/i.test(body)) return new LLMError('DAILY_QUOTA', detail);
    return new LLMError('RATE_LIMIT', detail, { retryAfterMs: parseRetryDelayMs(body, headers) });
  }
  if (status >= 500) return new LLMError('SERVER', detail);
  return new LLMError('BAD_REQUEST', detail);
}

export class LLMClient {
  constructor(o) {
    this.apiKey = o.apiKey || '';
    this.baseUrl = o.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
    this.models = o.models && o.models.length ? o.models : DEFAULT_MODELS;
    this.guard = o.guard;
    this.fallback = o.fallback || null; // optional OpenAI-compatible provider (UNTESTED)
    this.mock = !!o.mock;
    this.minGapMs = o.minGapMs ?? 6000;
    this.maxAttempts = o.maxAttempts ?? 3;
    this.fetchImpl = o.fetchImpl || globalThis.fetch;
    this.sleepImpl = o.sleepImpl || sleep;
    this.log = o.log || console.log;
    this.secrets = [this.apiKey, this.fallback?.apiKey].filter(Boolean);
    this.lastCall = 0;
    this.modelsUsed = new Set();
  }

  async json(opts) {
    if (this.mock) return opts.mockFn();
    const failures = [];
    for (const model of this.models) {
      try {
        return await this._tryModel('gemini', model, opts);
      } catch (e) {
        if (!(e instanceof LLMError)) throw e;
        if (['AUTH', 'USAGE_LIMIT', 'TRUNCATED', 'BAD_JSON'].includes(e.kind)) throw e;
        failures.push(`${model}: ${e.kind} (${e.message})`);
        this.log(`   Warning: ${model} failed (${e.kind}). Trying the next option...`);
      }
    }
    if (this.fallback) {
      try {
        return await this._tryModel('openai', this.fallback.model, opts);
      } catch (e) {
        if (!(e instanceof LLMError)) throw e;
        if (['AUTH', 'USAGE_LIMIT', 'TRUNCATED', 'BAD_JSON'].includes(e.kind)) throw e;
        failures.push(`fallback ${this.fallback.model}: ${e.kind} (${e.message})`);
      }
    }
    throw new LLMError('ALL_FAILED', `Every AI option failed. ${failures.join(' | ')}`);
  }

  async _spacing() {
    const wait = this.lastCall + this.minGapMs - Date.now();
    if (wait > 0) await this.sleepImpl(wait);
    this.lastCall = Date.now();
  }

  async _tryModel(provider, model, opts) {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      this.guard.beforeRequest(model); // may stop everything if the daily safety limit is reached
      await this._spacing();
      try {
        const text = provider === 'gemini' ? await this._gemini(model, opts) : await this._openai(opts);
        const parsed = parseJsonLoose(text);
        this.modelsUsed.add(model);
        return parsed;
      } catch (err) {
        let e = err;
        if (!(e instanceof LLMError)) {
          e = new LLMError('NETWORK', redact(`Network problem: ${err?.message || err}`, this.secrets));
        }
        this.guard.noteError();
        const retryable = ['SERVER', 'NETWORK', 'RATE_LIMIT'].includes(e.kind);
        if (retryable && attempt < this.maxAttempts) {
          const wait = e.retryAfterMs ?? Math.min(60000, 5000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 1000));
          this.log(`   Warning: ${model}: ${e.kind}. Waiting ${Math.round(wait / 1000)}s then trying again (${attempt}/${this.maxAttempts})...`);
          await this.sleepImpl(wait);
          continue;
        }
        throw e;
      }
    }
    throw new LLMError('ALL_FAILED', `${model} failed after ${this.maxAttempts} attempts.`);
  }

  async _gemini(model, opts) {
    const url = `${this.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: opts.system }] },
      contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
      generationConfig: {
        temperature: opts.temperature ?? 0.8,
        maxOutputTokens: opts.maxOutputTokens ?? 16384,
        responseMimeType: 'application/json',
      },
    };
    // The key goes in a header (never in the web address) so it cannot leak into logs.
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });
    const raw = await res.text();
    if (!res.ok) throw classifyHttpError(res.status, raw, res.headers, this.secrets);
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new LLMError('SERVER', 'The AI service sent a reply that was not JSON.');
    }
    if (data.promptFeedback?.blockReason) throw new LLMError('BLOCKED', `The AI refused this request (${data.promptFeedback.blockReason}).`);
    const cand = data.candidates?.[0];
    if (!cand) throw new LLMError('SERVER', 'The AI service returned no answer.');
    const text = (cand.content?.parts || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    if (cand.finishReason === 'MAX_TOKENS') throw new LLMError('TRUNCATED', 'The AI answer was cut off (too long).');
    if (!text.trim()) {
      if (cand.finishReason && cand.finishReason !== 'STOP') throw new LLMError('BLOCKED', `The AI stopped without an answer (${cand.finishReason}).`);
      throw new LLMError('SERVER', 'The AI returned an empty answer.');
    }
    return text;
  }

  // Optional backup provider that speaks the common "OpenAI-compatible" format. UNTESTED.
  async _openai(opts) {
    const fb = this.fallback;
    const res = await this.fetchImpl(`${fb.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fb.apiKey}` },
      body: JSON.stringify({
        model: fb.model,
        temperature: opts.temperature ?? 0.8,
        max_tokens: opts.maxOutputTokens ?? 8192,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: opts.system },
          { role: 'user', content: opts.prompt },
        ],
      }),
      signal: AbortSignal.timeout(180000),
    });
    const raw = await res.text();
    if (!res.ok) throw classifyHttpError(res.status, raw, res.headers, this.secrets);
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new LLMError('SERVER', 'The backup AI service sent a reply that was not JSON.');
    }
    const ch = data.choices?.[0];
    if (ch?.finish_reason === 'length') throw new LLMError('TRUNCATED', 'The backup AI answer was cut off.');
    const text = ch?.message?.content || '';
    if (!text.trim()) throw new LLMError('SERVER', 'The backup AI returned an empty answer.');
    return text;
  }
}

// ============================================================
// Prompts
// ============================================================
export function systemPrompt(langKey, formatKey) {
  return [
    'You are an award-winning YouTube scriptwriter and documentary storyteller who writes for Indian audiences.',
    'You write ORIGINAL scripts in your own words. Never copy existing scripts, articles, books or subtitles.',
    '',
    `LANGUAGE: ${LANGUAGE_RULES[langKey]}`,
    'All other fields (visual descriptions, search queries, animation details, character details, sound effects, purposes, key points, facts_to_verify) must be written in ENGLISH.',
    '',
    `VIDEO FORMAT: ${FORMATS[formatKey]}`,
    '',
    'STORY CRAFT:',
    '- Scene 1 is the HOOK. It must grab attention within 5-10 seconds with a surprising fact, a bold question, a dramatic moment or a mystery. Never start with greetings, channel introductions or "today we will talk about".',
    '- Scene 2 is the INTRO. It promises what the viewer will learn or feel and why it matters, creating curiosity.',
    '- Body scenes each move the story forward. Where natural, end a scene with a small open question or cliffhanger so viewers keep watching. Mix short punchy sentences with longer ones.',
    '- The last scene is the OUTRO: a satisfying conclusion, one thought-provoking closing line and a short, friendly call to subscribe/comment in the video language.',
    '',
    'ACCURACY RULES:',
    '- Only state facts you are confident about. If something is uncertain or disputed, say so in the narration instead of inventing details.',
    '- Never invent quotes, statistics, dates or names. List every date, number, name and strong claim you used in facts_to_verify so a human can check it.',
    '- No defamatory claims about real living people. No hate, no stereotypes, no calls for violence.',
    '',
    'OUTPUT RULES: Reply with ONE valid JSON object only. No markdown, no code fences, no commentary. Escape double quotes inside strings.',
  ].join('\n');
}

export function planTargets(durationSeconds, langKey) {
  const wps = LANGUAGES[langKey].wordsPerSecond;
  return {
    sceneCount: clamp(Math.round(durationSeconds / 13), 4, 50),
    wordsForSeconds: (sec) => Math.max(8, Math.round((sec - 0.6) * wps)),
    totalWords: Math.round(durationSeconds * wps),
  };
}

export function outlinePrompt(p) {
  return [
    'TASK: Plan the video as a list of scenes. Do not write the narration yet.',
    '',
    `Topic: ${p.topic}`,
    `Format: ${p.format}`,
    `Language of the video: ${LANGUAGES[p.language].label}`,
    `Target length: ${p.targetSeconds} seconds (about ${p.totalWords} narrated words in total).`,
    p.notes ? `Extra instructions from the creator: ${p.notes}` : '',
    '',
    `Plan exactly ${p.sceneCount} scenes. Scene 1 is the hook (8-15 seconds), scene 2 is the intro, the last scene is the outro, all others are body scenes. The target_seconds of all scenes should add up to about ${p.targetSeconds}.`,
    'If the topic is ambiguous, choose the most common meaning. Key points must be concrete beats of the story or concrete facts, not vague ideas.',
    '',
    'Return JSON in exactly this shape:',
    '{"title": "catchy video title in the video language", "logline": "one-sentence summary in the video language", "scenes": [ {"id": 1, "type": "hook", "purpose": "English: what this scene does", "key_points": ["English beat 1", "English beat 2"], "target_seconds": 12} ]}',
  ].filter((x) => x !== '').join('\n');
}

const SCENE_SPEC = `{
  "id": <number, same as in the list>,
  "title": "short scene title in the video language",
  "narration": "the exact words the narrator speaks, in the video language, about the requested number of words",
  "on_screen_text": "very short text shown on screen (max 8 words) in the video language, or empty string",
  "visual": {
    "type": one of ${JSON.stringify(VISUAL_TYPES)},
    "description": "English: concrete description of what the viewer sees",
    "search_queries_en": ["2-3 short English stock-footage search queries (2-4 words each, no real people's names, no brands)"]
  },
  "animation": {
    "camera": one of ${JSON.stringify(CAMERAS)},
    "transition_in": one of ${JSON.stringify(TRANSITIONS)},
    "motion_graphics": [ {"kind": one of ${JSON.stringify(MOTION_KINDS)}, "text": "text to show (video language)", "details": "English: how it looks and moves", "data": {"labels": ["A","B"], "values": [10, 20], "unit": "%"} } ],
    "character": null or {"role": "English, e.g. young farmer", "outfit_or_era": "English", "expression": one of ${JSON.stringify(EXPRESSIONS)}, "gesture": one of ${JSON.stringify(GESTURES)}}
  },
  "audio": {
    "narration_style": one of ${JSON.stringify(NARRATION_STYLES)},
    "music_mood": one of ${JSON.stringify(MUSIC_MOODS)},
    "sfx": ["short English sound effect names"],
    "pause_after_seconds": <number 0 to 2>
  },
  "facts_to_verify": ["English: every date, number, name or claim a human should double-check"]
}`;

export function scenesPrompt(p) {
  const outline = p.allPlans.map((x) => `${x.id}. [${x.type}] ${x.purpose}`).join('\n');
  const todo = p.batch
    .map(
      (x) =>
        `- id ${x.id} | type ${x.type} | about ${x.target_seconds}s | about ${p.wordsForSeconds(x.target_seconds)} narrated words | purpose: ${x.purpose} | key points: ${x.key_points.join('; ') || '(your choice)'}`
    )
    .join('\n');
  const prev = p.previous.length ? p.previous.map((s) => `Scene ${s.id}: ${s.narration}`).join('\n') : '(nothing yet: this batch starts the video)';
  return [
    'TASK: Write the complete scenes listed under "SCENES TO WRITE NOW".',
    '',
    `Video title: ${p.title}`,
    `Topic: ${p.topic}`,
    `Format: ${p.format}`,
    `Language of the video: ${LANGUAGES[p.language].label}`,
    p.notes ? `Extra instructions from the creator: ${p.notes}` : '',
    '',
    'FULL OUTLINE (for context):',
    outline,
    '',
    'END OF THE STORY SO FAR (continue smoothly from here, do not repeat it):',
    prev,
    '',
    'SCENES TO WRITE NOW:',
    todo,
    '',
    `Return JSON: {"scenes": [ ...exactly ${p.batch.length} scene objects, in the same order... ]}`,
    'Every scene object must have exactly these fields:',
    SCENE_SPEC,
    '',
    'RULES:',
    '- Stay close to the requested word count for each scene (within about 15 percent).',
    '- Use a mix of visual types across the video: animated_map for places and journeys, chart or infographic for numbers, character_animation for human moments, historical_image for the past, kinetic_text for key phrases, stock_footage for general footage. Always plan camera movement; never leave the picture static unless there is a reason.',
    '- Use character_animation only when a person helps the story; otherwise set character to null.',
    '- Include "data" inside a motion graphic only for counters and charts, and only with real or clearly illustrative numbers that you list in facts_to_verify.',
    '- Do not mention scene numbers in the narration.',
  ].filter((x) => x !== '').join('\n');
}

// ============================================================
// TEST MODE: fake AI answers (no key, no internet). Used for testing only.
// ============================================================
const MOCK_TEXT = {
  hindi: (n) => `यह दृश्य ${n} का परीक्षण पाठ है। असली स्क्रिप्ट बनाने के लिए एआई कुंजी जोड़ें और फिर से चलाएं। यह केवल कार्यप्रवाह की जांच के लिए है।`,
  punjabi: (n) => `ਇਹ ਦ੍ਰਿਸ਼ ${n} ਦਾ ਟੈਸਟ ਪਾਠ ਹੈ। ਅਸਲੀ ਸਕ੍ਰਿਪਟ ਬਣਾਉਣ ਲਈ ਏਆਈ ਕੁੰਜੀ ਜੋੜੋ ਅਤੇ ਦੁਬਾਰਾ ਚਲਾਓ। ਇਹ ਸਿਰਫ਼ ਕੰਮ ਦੀ ਜਾਂਚ ਲਈ ਹੈ।`,
  english: (n) => `This is test scene ${n}. Add your AI key and run again to get a real script. This text only checks that the workflow works.`,
};

export function mockOutline(p) {
  const n = p.sceneCount;
  const each = Math.round(p.targetSeconds / n);
  const scenes = [];
  for (let i = 1; i <= n; i++) {
    scenes.push({ id: i, type: i === 1 ? 'hook' : i === 2 ? 'intro' : i === n ? 'outro' : 'body', purpose: `Test scene ${i}`, key_points: [`Test point ${i}`], target_seconds: each });
  }
  return { title: `[TEST MODE] ${p.topic}`.slice(0, 100), logline: MOCK_TEXT[p.language](0), scenes };
}

export function mockScenes(batch, p) {
  return {
    scenes: batch.map((plan) => ({
      id: plan.id,
      title: `Test scene ${plan.id}`,
      narration: MOCK_TEXT[p.language](plan.id),
      on_screen_text: plan.id === 1 ? MOCK_TEXT[p.language](0).split(' ').slice(0, 3).join(' ') : '',
      visual: {
        type: ['stock_footage', 'animated_map', 'chart', 'character_animation', 'kinetic_text'][plan.id % 5],
        description: `Test visual for scene ${plan.id}`,
        search_queries_en: ['test footage', 'sample video'],
      },
      animation: {
        camera: CAMERAS[plan.id % CAMERAS.length],
        transition_in: TRANSITIONS[plan.id % TRANSITIONS.length],
        motion_graphics:
          plan.id % 3 === 0
            ? [{ kind: 'bar_chart', text: 'Test chart', details: 'Bars grow upward', data: { labels: ['A', 'B', 'C'], values: [10, 25, 40], unit: '%' } }]
            : [{ kind: 'kinetic_text', text: 'Test', details: 'Words pop in one by one' }],
        character: plan.id % 4 === 0 ? { role: 'narrator guide', outfit_or_era: 'modern clothes', expression: 'happy', gesture: 'waving' } : null,
      },
      audio: { narration_style: NARRATION_STYLES[plan.id % NARRATION_STYLES.length], music_mood: MUSIC_MOODS[1 + (plan.id % (MUSIC_MOODS.length - 1))], sfx: ['whoosh'], pause_after_seconds: 0.3 },
      facts_to_verify: [],
    })),
  };
}
