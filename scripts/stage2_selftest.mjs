// ============================================================
// Stage 2 - Self-test (needs no API key and no internet)
// Run: node stage2_selftest.mjs
// ============================================================
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LLMClient,
  LLMError,
  LANGUAGES,
  FORMATS,
  SCHEMA_VERSION,
  UsageGuard,
  classifyHttpError,
  countWords,
  estimateSeconds,
  mockOutline,
  mockScenes,
  normalizeScene,
  pacificDate,
  parseJsonLoose,
  planTargets,
  redact,
  refreshDurations,
  scriptRatio,
  scriptToMarkdown,
  validateScript,
} from './stage2_lib.mjs';

let passed = 0;
let failed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stage2-'));

// ---------- helpers ----------
function makeMockScript(langKey, minutes = 1, formatKey = 'documentary') {
  const targetSeconds = minutes * 60;
  const t = planTargets(targetSeconds, langKey);
  const params = { topic: 'Test topic', language: langKey, format: formatKey, targetSeconds, sceneCount: t.sceneCount };
  const outline = mockOutline(params);
  const plans = outline.scenes.map((s) => ({ ...s }));
  const raw = mockScenes(plans, params);
  const scenes = plans.map((p, i) => normalizeScene(raw.scenes[i], p, langKey).scene);
  const script = {
    schema_version: SCHEMA_VERSION,
    meta: {
      project_id: 'p-test', topic: 'Test topic', title: 'Test title', logline: 'x', language: langKey, language_code: LANGUAGES[langKey].code,
      format: formatKey, target_duration_seconds: targetSeconds, estimated_total_seconds: 0, scene_count: scenes.length,
      narration_word_count: 0, status: 'draft', generator: 'test', models_used: [], notes: '',
    },
    scenes,
  };
  return refreshDurations(script);
}

const resp = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const geminiOk = (obj, extra = {}) => resp(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP', ...extra }] });

function makeClient(responses, over = {}) {
  const calls = [];
  const sleeps = [];
  let i = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const r = responses[Math.min(i, responses.length - 1)];
    i++;
    return typeof r === 'function' ? r(url, init) : r;
  };
  const guard = over.guard || new UsageGuard(path.join(tmp, `usage-${Math.random()}.json`), over.max ?? 100);
  const client = new LLMClient({
    apiKey: 'TEST-KEY-1234567890',
    models: over.models || ['model-a', 'model-b'],
    guard,
    fetchImpl,
    sleepImpl: async (ms) => sleeps.push(ms),
    minGapMs: 0,
    log: () => {},
    maxAttempts: 3,
    ...over.client,
  });
  return { client, calls, sleeps, guard };
}
const ask = (client) => client.json({ system: 's', prompt: 'p', mockFn: () => ({}) });

// ============================================================
// Tests
// ============================================================
test('word count and duration estimate behave sensibly', () => {
  assert.equal(countWords('  a  b   c '), 3);
  assert.equal(countWords(''), 0);
  const short = estimateSeconds('यह एक छोटा वाक्य है', 'hindi');
  const long = estimateSeconds('यह एक छोटा वाक्य है '.repeat(10), 'hindi');
  assert.ok(long > short * 5, 'longer text must take longer');
  assert.ok(estimateSeconds('a b c d e f g h', 'english', 1) > estimateSeconds('a b c d e f g h', 'english', 0));
});

test('script detection: Hindi, Punjabi, English', () => {
  assert.ok(scriptRatio('यह एक हिंदी वाक्य है।', 'hindi') > 0.95);
  assert.ok(scriptRatio('This is English only', 'hindi') < 0.05);
  assert.ok(scriptRatio('ਇਹ ਇੱਕ ਪੰਜਾਬੀ ਵਾਕ ਹੈ।', 'punjabi') > 0.95);
  assert.ok(scriptRatio('यह हिंदी है', 'punjabi') < 0.05);
  assert.ok(scriptRatio('Plain English text here', 'english') > 0.95);
  assert.ok(scriptRatio('यह AI वीडियो है', 'hindi') > 0.6, 'a short English word like AI must be allowed');
  assert.equal(scriptRatio('1857 !!!', 'hindi'), 0);
});

test('normalizeScene repairs bad values instead of failing', () => {
  const plan = { id: 4, type: 'body' };
  const { scene, notes } = normalizeScene(
    {
      title: ' T ',
      narration: 'यह   दृश्य   का   पाठ   है',
      visual: { type: 'Stock Footage', description: 'd', search_queries_en: ['a', '', 'b', 'c', 'd', 'e'] },
      animation: {
        camera: 'zoom-in-super', transition_in: 'Fade',
        motion_graphics: [{ kind: 'bar_chart', data: { labels: ['A', 'B'], values: [1] } }, 'junk'],
        character: { role: 'king', expression: 'furious', gesture: 'waving' },
      },
      audio: { narration_style: 'epic-voice', music_mood: 'EPIC', sfx: ['boom'], pause_after_seconds: 99 },
    },
    plan,
    'hindi'
  );
  assert.equal(scene.id, 4);
  assert.equal(scene.type, 'body');
  assert.equal(scene.visual.type, 'stock_footage');
  assert.equal(scene.visual.search_queries_en.length, 4);
  assert.equal(scene.animation.camera, 'slow_zoom_in');
  assert.equal(scene.animation.transition_in, 'fade');
  assert.equal(scene.animation.motion_graphics.length, 1, 'junk motion graphic dropped');
  assert.equal(scene.animation.motion_graphics[0].data, undefined, 'mismatched chart data dropped');
  assert.equal(scene.animation.character.expression, 'neutral');
  assert.equal(scene.audio.music_mood, 'epic');
  assert.equal(scene.audio.pause_after_seconds, 3);
  assert.ok(notes.length >= 3);
  assert.equal(scene.narration, 'यह दृश्य का पाठ है');
});

for (const lang of Object.keys(LANGUAGES)) {
  for (const fmt of Object.keys(FORMATS)) {
    test(`a generated ${lang}/${fmt} script passes strict validation`, () => {
      const script = makeMockScript(lang, 3, fmt);
      const r = validateScript(script, { strictLanguage: true });
      assert.deepEqual(r.errors, []);
      assert.ok(script.meta.estimated_total_seconds > 0);
      assert.ok(script.scenes.length >= 4);
    });
  }
}

test('validator catches common mistakes', () => {
  const base = () => makeMockScript('hindi', 1);
  let s = base();
  s.scenes[0].type = 'body';
  assert.ok(validateScript(s).errors.some((e) => /first scene/.test(e)));

  s = base();
  s.scenes[2].audio.music_mood = 'disco';
  assert.ok(validateScript(s).errors.some((e) => /music_mood/.test(e)));

  s = base();
  s.meta.status = 'maybe';
  assert.ok(validateScript(s).errors.some((e) => /status/.test(e)));

  s = base();
  s.scenes[1].narration = 'This narration is written in English by mistake here.';
  assert.deepEqual(validateScript(s, { strictLanguage: false }).errors, [], 'warning only when editing');
  assert.ok(validateScript(s, { strictLanguage: false }).warnings.some((w) => /Devanagari/.test(w)));
  assert.ok(validateScript(s, { strictLanguage: true }).errors.some((e) => /Devanagari/.test(e)));

  s = base();
  s.scenes[2].animation.motion_graphics = [{ kind: 'bar_chart', text: '', details: '', data: { labels: ['A', 'B'], values: [1] } }];
  assert.ok(validateScript(s).errors.some((e) => /same \(non-zero\) length/.test(e)));

  s = base();
  s.scenes[1].id = 7;
  assert.ok(validateScript(s).errors.some((e) => /id should be 2/.test(e)));

  s = base();
  s.scenes[0].visual.type = 'stock_footage';
  s.scenes[0].visual.search_queries_en = [];
  assert.ok(validateScript(s).errors.some((e) => /search query/.test(e)));

  s = base();
  s.scenes[3].narration = '';
  assert.ok(validateScript(s).errors.some((e) => /too short/.test(e)));

  s = base();
  s.meta.target_duration_seconds = 1000;
  assert.ok(validateScript(s).warnings.some((w) => /target was 1000s/.test(w)));

  assert.ok(validateScript(null).errors.length > 0);
  assert.ok(validateScript({ schema_version: '1.0', meta: {}, scenes: [] }).errors.length > 0);
});

test('markdown contains every scene and the edit hint', () => {
  const s = makeMockScript('english', 1);
  const md = scriptToMarkdown(s);
  for (const sc of s.scenes) assert.ok(md.includes(sc.narration) && md.includes(`## Scene ${sc.id}:`));
  assert.ok(md.includes('approved'));
});

test('parseJsonLoose handles fences and extra text, and rejects garbage', () => {
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Here you go: {"a":{"b":2}} thanks'), { a: { b: 2 } });
  assert.throws(() => parseJsonLoose('no json here'), (e) => e.kind === 'BAD_JSON');
  assert.throws(() => parseJsonLoose('{"a": '), (e) => e.kind === 'BAD_JSON');
});

test('redact hides secrets', () => {
  assert.equal(redact('key=ABCDEFGH12345 ok', ['ABCDEFGH12345']), 'key=*** ok');
  assert.equal(redact('short', ['abc']), 'short', 'very short secrets are ignored');
});

test('http errors are classified correctly', () => {
  const k = (status, body) => classifyHttpError(status, typeof body === 'string' ? body : JSON.stringify(body), { get: () => null }, []).kind;
  assert.equal(k(400, { error: { message: 'API key not valid. Please pass a valid API key.' } }), 'AUTH');
  assert.equal(k(403, { error: { message: 'denied' } }), 'AUTH');
  assert.equal(k(404, { error: { message: 'model not found' } }), 'NOT_FOUND');
  assert.equal(k(429, { error: { message: 'quota exceeded for metric GenerateRequestsPerDayPerProjectPerModel' } }), 'DAILY_QUOTA');
  assert.equal(k(429, { error: { message: 'quota exceeded, limit: 0' } }), 'DAILY_QUOTA');
  assert.equal(k(429, { error: { message: 'Resource exhausted per minute' } }), 'RATE_LIMIT');
  assert.equal(k(503, { error: { message: 'overloaded' } }), 'SERVER');
  assert.equal(k(400, { error: { message: 'bad field' } }), 'BAD_REQUEST');
  const e = classifyHttpError(429, '{"error":{"message":"slow down","details":[{"retryDelay":"34s"}]}}', { get: () => null }, []);
  assert.equal(e.retryAfterMs, 35000);
});

test('usage guard counts, blocks at the limit, rolls over days and prunes old days', () => {
  const f = path.join(tmp, 'guard.json');
  let now = new Date('2026-12-20T12:00:00Z');
  const g = new UsageGuard(f, 3, () => now);
  g.beforeRequest('m');
  g.beforeRequest('m');
  g.beforeRequest('n');
  assert.equal(g.used(), 3);
  assert.throws(() => g.beforeRequest('m'), (e) => e.kind === 'USAGE_LIMIT');
  const g2 = new UsageGuard(f, 3, () => now);
  assert.equal(g2.used(), 3, 'usage is remembered between runs');
  now = new Date('2026-12-22T12:00:00Z');
  assert.equal(g2.used(), 0, 'a new day starts at zero');
  for (let d = 1; d <= 20; d++) {
    now = new Date(Date.UTC(2027, 0, d, 12));
    g2.beforeRequest('m');
  }
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).days).length <= 14);
  assert.match(pacificDate(new Date('2026-12-20T05:00:00Z')), /^2026-12-19$/, 'Pacific date is behind UTC');
});

test('client: retries after a server error and sends the key only in a header', async () => {
  const { client, calls, sleeps } = makeClient([resp(503, { error: { message: 'overloaded' } }), geminiOk({ ok: 1 })]);
  const out = await ask(client);
  assert.deepEqual(out, { ok: 1 });
  assert.equal(calls.length, 2);
  assert.equal(sleeps.length, 1);
  for (const c of calls) {
    assert.ok(!c.url.includes('TEST-KEY'), 'key must never be in the URL');
    assert.equal(c.init.headers['x-goog-api-key'], 'TEST-KEY-1234567890');
  }
});

test('client: waits as long as Google asks on a rate limit', async () => {
  const { client, sleeps } = makeClient([resp(429, '{"error":{"message":"slow down"},"details":[{"retryDelay":"12s"}]}'), geminiOk({ ok: 2 })]);
  assert.deepEqual(await ask(client), { ok: 2 });
  assert.equal(sleeps[0], 13000);
});

test('client: moves to the next model when the daily quota is used up', async () => {
  const { client, calls } = makeClient([resp(429, { error: { message: 'exceeded GenerateRequestsPerDayPerProjectPerModel' } }), geminiOk({ ok: 3 })]);
  assert.deepEqual(await ask(client), { ok: 3 });
  assert.ok(calls[0].url.includes('model-a') && calls[1].url.includes('model-b'));
  assert.ok(client.modelsUsed.has('model-b'));
});

test('client: moves on when a model is missing (404)', async () => {
  const { client } = makeClient([resp(404, { error: { message: 'model not found' } }), geminiOk({ ok: 4 })]);
  assert.deepEqual(await ask(client), { ok: 4 });
});

test('client: a bad key stops immediately with a clear error', async () => {
  const { client, calls } = makeClient([resp(400, { error: { message: 'API key not valid' } })]);
  await assert.rejects(ask(client), (e) => e.kind === 'AUTH');
  assert.equal(calls.length, 1, 'must not keep trying with a bad key');
});

test('client: gives up with ALL_FAILED when every model is out of quota', async () => {
  const { client } = makeClient([resp(429, { error: { message: 'per day quota' } })]);
  await assert.rejects(ask(client), (e) => e.kind === 'ALL_FAILED');
});

test('client: reports cut-off answers and ignores "thinking" parts', async () => {
  let t = makeClient([resp(200, { candidates: [{ content: { parts: [{ text: '{"a":' }] }, finishReason: 'MAX_TOKENS' }] })]);
  await assert.rejects(ask(t.client), (e) => e.kind === 'TRUNCATED');
  t = makeClient([resp(200, { candidates: [{ content: { parts: [{ text: 'secret thoughts', thought: true }, { text: '{"a":5}' }] }, finishReason: 'STOP' }] })]);
  assert.deepEqual(await ask(t.client), { a: 5 });
});

test('client: a refused request moves on, an empty answer is an error', async () => {
  let t = makeClient([resp(200, { promptFeedback: { blockReason: 'SAFETY' } }), geminiOk({ ok: 6 })]);
  assert.deepEqual(await ask(t.client), { ok: 6 });
  t = makeClient([resp(200, { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }] })], { models: ['only'], client: { maxAttempts: 1 } });
  await assert.rejects(ask(t.client), (e) => e.kind === 'ALL_FAILED');
});

test('client: network failure is retried and the key is hidden in the error', async () => {
  const t = makeClient([() => { throw new Error('connect failed for TEST-KEY-1234567890'); }, geminiOk({ ok: 7 })]);
  assert.deepEqual(await ask(t.client), { ok: 7 });
  const t2 = makeClient([() => { throw new Error('connect failed for TEST-KEY-1234567890'); }], { models: ['only'], client: { maxAttempts: 1 } });
  await assert.rejects(ask(t2.client), (e) => e.kind === 'ALL_FAILED' && !e.message.includes('TEST-KEY'));
});

test('client: the daily safety limit stops the run before calling the AI', async () => {
  const guard = new UsageGuard(path.join(tmp, 'limit.json'), 1);
  const t = makeClient([geminiOk({ ok: 8 })], { guard });
  assert.deepEqual(await ask(t.client), { ok: 8 });
  await assert.rejects(ask(t.client), (e) => e.kind === 'USAGE_LIMIT');
  assert.equal(t.calls.length, 1);
});

test('client: optional backup provider is used when Gemini fails (untested against real services)', async () => {
  const t = makeClient(
    [
      resp(429, { error: { message: 'per day quota' } }),
      (url) => {
        assert.ok(url.endsWith('/chat/completions'));
        return resp(200, { choices: [{ message: { content: '{"from":"backup"}' }, finish_reason: 'stop' }] });
      },
    ],
    { models: ['only'], client: { fallback: { apiKey: 'BACKUP-KEY-123456', baseUrl: 'https://example.test/v1/', model: 'backup-model' } } }
  );
  assert.deepEqual(await ask(t.client), { from: 'backup' });
});

test('client: test mode never touches the network', async () => {
  const t = makeClient([() => { throw new Error('network used!'); }], { client: { mock: true } });
  assert.deepEqual(await t.client.json({ system: '', prompt: '', mockFn: () => ({ mocked: true }) }), { mocked: true });
  assert.equal(t.calls.length, 0);
});

// ---------- end-to-end runs of the real scripts ----------
function runGenerate(extraEnv) {
  return spawnSync(process.execPath, ['stage2_generate.mjs'], {
    env: { ...process.env, GEMINI_API_KEY: '', ...extraEnv },
    encoding: 'utf8',
    cwd: path.dirname(new URL(import.meta.url).pathname),
  });
}

for (const lang of Object.keys(LANGUAGES)) {
  test(`end-to-end test-mode run for ${lang}`, () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'e2e-'));
    const r = runGenerate({
      MOCK_LLM: '1', TOPIC: 'The story of a river', LANGUAGE: lang, FORMAT: 'storytelling', DURATION_MIN: '2', NOTES: 'x',
      PROJECTS_DIR: path.join(dir, 'projects'), USAGE_FILE: path.join(dir, 'usage.json'),
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const folders = fs.readdirSync(path.join(dir, 'projects'));
    assert.equal(folders.length, 1);
    assert.match(folders[0], new RegExp(`^p-\\d{8}-\\d{6}-${LANGUAGES[lang].short}-storytelling$`));
    const f = path.join(dir, 'projects', folders[0], 'script.json');
    const script = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(script.meta.status, 'draft');
    assert.equal(script.meta.language, lang);
    assert.ok(fs.existsSync(path.join(dir, 'projects', folders[0], 'script.md')));
    assert.deepEqual(validateScript(script, { strictLanguage: true }).errors, []);
    // the checker tool accepts it ...
    const ok = spawnSync(process.execPath, ['stage2_validate.mjs', f], { encoding: 'utf8', cwd: path.dirname(new URL(import.meta.url).pathname) });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    // ... and rejects it after a typical editing mistake
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"status": "draft"', '"status": "draft",,'));
    const bad = spawnSync(process.execPath, ['stage2_validate.mjs', f], { encoding: 'utf8', cwd: path.dirname(new URL(import.meta.url).pathname) });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /not valid JSON/);
  });
}

test('end-to-end: missing key without test mode gives a clear message', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'e2e-'));
  const r = runGenerate({ TOPIC: 'abc topic', LANGUAGE: 'hindi', FORMAT: 'historical', DURATION_MIN: '1', PROJECTS_DIR: path.join(dir, 'p'), USAGE_FILE: path.join(dir, 'u.json') });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GEMINI_API_KEY/);
});

test('end-to-end: bad inputs are rejected', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'e2e-'));
  const base = { MOCK_LLM: '1', PROJECTS_DIR: path.join(dir, 'p'), USAGE_FILE: path.join(dir, 'u.json') };
  assert.equal(runGenerate({ ...base, TOPIC: 'ab', LANGUAGE: 'hindi', FORMAT: 'historical', DURATION_MIN: '1' }).status, 1);
  assert.equal(runGenerate({ ...base, TOPIC: 'good topic', LANGUAGE: 'klingon', FORMAT: 'historical', DURATION_MIN: '1' }).status, 1);
  assert.equal(runGenerate({ ...base, TOPIC: 'good topic', LANGUAGE: 'hindi', FORMAT: 'comedy', DURATION_MIN: '1' }).status, 1);
  assert.equal(runGenerate({ ...base, TOPIC: 'good topic', LANGUAGE: 'hindi', FORMAT: 'historical', DURATION_MIN: '99' }).status, 1);
});

test('end-to-end: daily safety limit stops a real (non-test) run before any AI call', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'e2e-'));
  const usage = path.join(dir, 'u.json');
  fs.writeFileSync(usage, JSON.stringify({ days: { [pacificDate()]: { requests: 5, errors: 0, by_model: {} } } }));
  const r = runGenerate({ GEMINI_API_KEY: 'FAKE-KEY-FOR-LIMIT-TEST', TOPIC: 'good topic', LANGUAGE: 'hindi', FORMAT: 'historical', DURATION_MIN: '1', MAX_REQUESTS_PER_DAY: '5', PROJECTS_DIR: path.join(dir, 'p'), USAGE_FILE: usage });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /USAGE_LIMIT/);
});

test('validator --all and --project work, and reject unsafe names', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'val-'));
  const proj = path.join(dir, 'projects', 'p-1');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'script.json'), JSON.stringify(makeMockScript('punjabi', 1)));
  const cwd = path.dirname(new URL(import.meta.url).pathname);
  const env = { ...process.env, PROJECTS_DIR: path.join(dir, 'projects') };
  assert.equal(spawnSync(process.execPath, ['stage2_validate.mjs', '--all'], { env, cwd, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(process.execPath, ['stage2_validate.mjs', '--project', 'p-1'], { env, cwd, encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(process.execPath, ['stage2_validate.mjs', '--project', '../etc'], { env, cwd, encoding: 'utf8' }).status, 1);
  assert.equal(spawnSync(process.execPath, ['stage2_validate.mjs'], { env, cwd, encoding: 'utf8' }).status, 0, 'no files = nothing to check');
});


// ---------- end-to-end against a local FAKE Gemini server that misbehaves on purpose ----------
const HERE = path.dirname(new URL(import.meta.url).pathname);

function runGenerateAsync(extraEnv) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['stage2_generate.mjs'], { env: { ...process.env, GEMINI_API_KEY: '', ...extraEnv }, cwd: HERE });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function startFakeGemini(mode) {
  const stats = { requests: 0, outline: 0, scenes: 0, truncated: 0, wrongScript: 0, rateLimited: 0, serverError: 0, keyOk: true, continuity: false, noThoughtsLeak: true };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      stats.requests++;
      if (req.headers['x-goog-api-key'] !== 'FAKE-KEY-123456') stats.keyOk = false;
      const send = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const ok = (obj, finish = 'STOP') =>
        send(200, { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: JSON.stringify(obj) }] }, finishReason: finish }] });
      if (mode === 'badkey') return send(400, { error: { message: 'API key not valid. Please pass a valid API key.' } });
      if (mode === 'quota') return send(429, { error: { message: 'Quota exceeded for GenerateRequestsPerDayPerProjectPerModel' } });
      const prompt = JSON.parse(body).contents[0].parts[0].text;
      const langLabel = /Language of the video: (\w+)/.exec(prompt)[1];
      const language = langLabel.toLowerCase();
      if (prompt.includes('TASK: Plan the video')) {
        stats.outline++;
        if (stats.outline === 1) {
          stats.rateLimited++;
          return send(429, { error: { message: 'slow down', details: [{ retryDelay: '1s' }] } });
        }
        const n = Number(/Plan exactly (\d+) scenes/.exec(prompt)[1]);
        const secs = Number(/Target length: (\d+) seconds/.exec(prompt)[1]);
        return ok(mockOutline({ topic: 'Fake topic', language, sceneCount: n, targetSeconds: secs }));
      }
      stats.scenes++;
      const batch = [...prompt.matchAll(/- id (\d+) \| type (\w+) \| about (\d+)s/g)].map((m) => ({ id: Number(m[1]), type: m[2], target_seconds: Number(m[3]) }));
      if (batch.some((b) => b.id === 7) && prompt.includes('Scene 6: ')) stats.continuity = true;
      if (stats.scenes === 2) {
        stats.serverError++;
        return send(503, { error: { message: 'overloaded' } });
      }
      if (batch.length > 3 && stats.truncated < 1) {
        stats.truncated++;
        return ok({ scenes: [{ id: 1, title: 'cut' }] }, 'MAX_TOKENS');
      }
      const out = mockScenes(batch, { language });
      if (batch.some((b) => b.id === 3) && batch.length > 1 && stats.wrongScript < 1) {
        stats.wrongScript++;
        out.scenes.find((x) => x.id === 3).narration = 'This narration was written in the wrong script by the fake AI model.';
      }
      return ok(out);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, stats, url: `http://127.0.0.1:${server.address().port}/v1beta` })));
}

test('end-to-end vs fake Gemini: survives rate limit, 503, cut-off answers and wrong script', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'fake-'));
  const { server, stats, url } = await startFakeGemini('chaos');
  try {
    const r = await runGenerateAsync({
      GEMINI_API_KEY: 'FAKE-KEY-123456', GEMINI_BASE_URL: url, MIN_GAP_SECONDS: '0', BATCH_SIZE: '6',
      TOPIC: 'Fake topic', LANGUAGE: 'hindi', FORMAT: 'historical', DURATION_MIN: '2',
      PROJECTS_DIR: path.join(dir, 'projects'), USAGE_FILE: path.join(dir, 'usage.json'),
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(stats.rateLimited, 1);
    assert.equal(stats.serverError, 1);
    assert.equal(stats.truncated, 1, 'a cut-off answer must happen once');
    assert.equal(stats.wrongScript, 1, 'a wrong-script answer must happen once');
    assert.ok(stats.keyOk, 'key must be sent in the header');
    assert.ok(stats.continuity, 'later batches must receive the end of the story so far');
    const folder = fs.readdirSync(path.join(dir, 'projects'))[0];
    const script = JSON.parse(fs.readFileSync(path.join(dir, 'projects', folder, 'script.json'), 'utf8'));
    assert.equal(script.scenes.length, 9);
    assert.deepEqual(script.scenes.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(validateScript(script, { strictLanguage: true }).errors, []);
    assert.ok(!JSON.stringify(script).includes('thinking...'), 'thought parts must not leak into the script');
    assert.equal(script.meta.mock, undefined);
    assert.deepEqual(script.meta.models_used, ['gemini-3.5-flash-lite']);
    const usage = JSON.parse(fs.readFileSync(path.join(dir, 'usage.json'), 'utf8'));
    const today = Object.values(usage.days)[0];
    assert.equal(today.requests, stats.requests, 'every HTTP attempt is counted');
    assert.ok(today.errors >= 2);
    assert.ok(!(r.stdout + r.stderr).includes('FAKE-KEY-123456'), 'key must not appear in logs');
  } finally {
    server.close();
  }
});

test('end-to-end vs fake Gemini: a wrong key fails fast with a helpful hint', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'fake-'));
  const { server, stats, url } = await startFakeGemini('badkey');
  try {
    const r = await runGenerateAsync({
      GEMINI_API_KEY: 'FAKE-KEY-123456', GEMINI_BASE_URL: url, MIN_GAP_SECONDS: '0',
      TOPIC: 'Fake topic', LANGUAGE: 'english', FORMAT: 'educational', DURATION_MIN: '1',
      PROJECTS_DIR: path.join(dir, 'p'), USAGE_FILE: path.join(dir, 'u.json'),
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AUTH/);
    assert.match(r.stderr, /GEMINI_API_KEY/);
    assert.equal(stats.requests, 1);
    assert.ok(!fs.existsSync(path.join(dir, 'p')) || fs.readdirSync(path.join(dir, 'p')).length === 0, 'no half-finished project is saved');
  } finally {
    server.close();
  }
});

test('end-to-end vs fake Gemini: used-up free quota ends with a clear message', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'fake-'));
  const { server, url } = await startFakeGemini('quota');
  try {
    const r = await runGenerateAsync({
      GEMINI_API_KEY: 'FAKE-KEY-123456', GEMINI_BASE_URL: url, MIN_GAP_SECONDS: '0',
      TOPIC: 'Fake topic', LANGUAGE: 'punjabi', FORMAT: 'political', DURATION_MIN: '1',
      PROJECTS_DIR: path.join(dir, 'p'), USAGE_FILE: path.join(dir, 'u.json'),
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ALL_FAILED/);
    assert.match(r.stderr, /quota/i);
  } finally {
    server.close();
  }
});

test('GEMINI_BASE_URL is ignored unless it points to this computer (key safety)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'safe-'));
  const r = await runGenerateAsync({
    GEMINI_API_KEY: 'FAKE-KEY-123456', GEMINI_BASE_URL: 'http://evil.example.com/v1beta', MIN_GAP_SECONDS: '0', MAX_REQUESTS_PER_DAY: '1',
    TOPIC: 'Fake topic', LANGUAGE: 'english', FORMAT: 'educational', DURATION_MIN: '1',
    PROJECTS_DIR: path.join(dir, 'p'), USAGE_FILE: path.join(dir, 'u.json'),
  });
  // Without a network the real Google address fails; the point is the evil host was never contacted.
  assert.ok(!/evil\.example\.com/.test(r.stdout + r.stderr));
});

// ============================================================
for (const t of tests) {
  try {
    await t.fn();
    passed++;
    console.log(`PASS  ${t.name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${t.name}\n      ${String(e?.message || e).split('\n').slice(0, 12).join('\n      ')}`);
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
