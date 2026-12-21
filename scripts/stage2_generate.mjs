// ============================================================
// Stage 2 - Script generator
// Reads its settings from environment variables (set by the workflow).
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import {
  BEST_QUALITY_MODELS,
  DEFAULT_MODELS,
  FORMATS,
  LANGUAGES,
  LLMClient,
  LLMError,
  SCHEMA_VERSION,
  UsageGuard,
  clamp,
  mockOutline,
  mockScenes,
  normalizeScene,
  outlinePrompt,
  planTargets,
  refreshDurations,
  scenesPrompt,
  scriptRatio,
  scriptToMarkdown,
  str,
  systemPrompt,
  validateScript,
} from './stage2_lib.mjs';

const env = process.env;

function summary(md) {
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + '\n');
    } catch {
      /* summary is optional */
    }
  }
}

function die(message, hint = '') {
  console.error(`\nFAILED: ${message}`);
  if (hint) console.error(`What to do: ${hint}`);
  summary(`### Failed\n\n${message}\n\n${hint ? `**What to do:** ${hint}` : ''}`);
  process.exit(1);
}

// ---------- read and check the settings ----------
const topic = str(env.TOPIC, 400);
const langKey = str(env.LANGUAGE || 'hindi', 20).toLowerCase();
const formatKey = str(env.FORMAT || 'documentary', 30).toLowerCase();
const minutes = Number(env.DURATION_MIN || '3');
const notes = str(env.NOTES, 800);
const mock = env.MOCK_LLM === '1';
const projectsDir = env.PROJECTS_DIR || 'projects';
const usageFile = env.USAGE_FILE || 'usage/usage.json';
const maxPerDay = Number(env.MAX_REQUESTS_PER_DAY || '60');
const batchSize = clamp(Number(env.BATCH_SIZE || '6') || 6, 1, 10);
const apiKey = (env.GEMINI_API_KEY || '').trim();

if (topic.length < 3) die('The topic is empty or too short (needs at least 3 characters).', 'Type a topic when you start the workflow.');
if (!LANGUAGES[langKey]) die(`Unknown language "${langKey}".`, `Choose one of: ${Object.keys(LANGUAGES).join(', ')}.`);
if (!FORMATS[formatKey]) die(`Unknown format "${formatKey}".`, `Choose one of: ${Object.keys(FORMATS).join(', ')}.`);
if (!(minutes >= 0.5 && minutes <= 15)) die('The duration must be between 0.5 and 15 minutes.');
if (!(maxPerDay >= 1)) die('MAX_REQUESTS_PER_DAY must be at least 1.');
if (!mock && !apiKey) {
  die(
    'The secret GEMINI_API_KEY is missing, so the AI cannot be used.',
    'In your repository open Settings > Secrets and variables > Actions > New repository secret. Name: GEMINI_API_KEY, Secret: your key from Google AI Studio. (Or run once with "test_mode" ticked to test without a key.)'
  );
}

let models = (env.GEMINI_MODELS || '').split(',').map((x) => x.trim()).filter(Boolean);
if (!models.length) models = env.MODEL_PREFERENCE === 'best_quality' ? BEST_QUALITY_MODELS : DEFAULT_MODELS;

const fallback =
  env.FALLBACK_API_KEY && env.FALLBACK_BASE_URL && env.FALLBACK_MODEL
    ? { apiKey: env.FALLBACK_API_KEY.trim(), baseUrl: env.FALLBACK_BASE_URL.trim(), model: env.FALLBACK_MODEL.trim() }
    : null;

const guard = new UsageGuard(usageFile, maxPerDay);
// GEMINI_BASE_URL is only honoured for a local test server, so a key can never be sent elsewhere by accident.
const localBase = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(env.GEMINI_BASE_URL || '') ? env.GEMINI_BASE_URL : undefined;
const client = new LLMClient({ apiKey, baseUrl: localBase, models, guard, fallback, mock, minGapMs: Number(env.MIN_GAP_SECONDS || '6') * 1000 });

const targetSeconds = Math.round(minutes * 60);
const targets = planTargets(targetSeconds, langKey);
const params = {
  topic,
  language: langKey,
  format: formatKey,
  notes,
  targetSeconds,
  sceneCount: targets.sceneCount,
  totalWords: targets.totalWords,
};

console.log('Stage 2: script generator');
console.log(`Topic: ${topic}`);
console.log(`Language: ${langKey} | Format: ${formatKey} | Length: ${minutes} min | Scenes planned: ${targets.sceneCount}`);
console.log(mock ? 'TEST MODE: using fake text, no AI key is used.' : `AI models, in order: ${models.join(', ')}`);
console.log(`Daily safety limit: ${guard.used()} of ${maxPerDay} requests already used today.`);

// ---------- helpers ----------
async function retryContent(fn, tries = 2) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof LLMError && ['TRUNCATED', 'BAD_JSON', 'BAD_CONTENT'].includes(e.kind)) {
        last = e;
        console.log(`   Warning: ${e.kind}: ${e.message} (try ${i}/${tries})`);
        continue;
      }
      throw e;
    }
  }
  throw last;
}

function planOutline(outline) {
  const list = Array.isArray(outline?.scenes) ? outline.scenes.slice(0, 60) : [];
  if (list.length < 3) throw new LLMError('BAD_CONTENT', 'The outline had fewer than 3 scenes.');
  const n = list.length;
  let plans = list.map((s, i) => ({
    id: i + 1,
    type: i === 0 ? 'hook' : i === 1 ? 'intro' : i === n - 1 ? 'outro' : 'body',
    purpose: str(s?.purpose, 300) || `Scene ${i + 1}`,
    key_points: (Array.isArray(s?.key_points) ? s.key_points : []).map((x) => str(x, 200)).filter(Boolean).slice(0, 6),
    target_seconds: clamp(Number(s?.target_seconds) || 13, 5, 40),
  }));
  const sum = plans.reduce((a, p) => a + p.target_seconds, 0);
  const factor = targetSeconds / sum;
  plans = plans.map((p) => ({ ...p, target_seconds: clamp(Math.round(p.target_seconds * factor), 5, 40) }));
  return plans;
}

const written = []; // all scenes written so far (used so each batch continues the story)

function buildScenes(raw, batch) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.scenes) ? raw.scenes : [];
  if (list.length !== batch.length) throw new LLMError('BAD_CONTENT', `Expected ${batch.length} scenes but the AI sent ${list.length}.`);
  const out = [];
  for (let i = 0; i < batch.length; i++) {
    const { scene, notes: n } = normalizeScene(list[i], batch[i], langKey);
    if (scene.narration.split(' ').length < 5) throw new LLMError('BAD_CONTENT', `Scene ${scene.id}: narration is empty or too short.`);
    const need = LANGUAGES[langKey].minRatio;
    const ratio = scriptRatio(scene.narration, langKey);
    if (ratio < need) {
      throw new LLMError('BAD_CONTENT', `Scene ${scene.id}: narration was not written in ${LANGUAGES[langKey].script} script (${Math.round(ratio * 100)}%).`);
    }
    if (!scene.visual.description) throw new LLMError('BAD_CONTENT', `Scene ${scene.id}: visual description is empty.`);
    if (n.length) console.log(`   Fixed small issues in scene ${scene.id}: ${n.join('; ')}`);
    out.push(scene);
  }
  return out;
}

async function writeBatch(batch, ctx) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const prompt = scenesPrompt({
        ...params,
        title: ctx.title,
        allPlans: ctx.plans,
        batch,
        previous: written.slice(-2),
        wordsForSeconds: targets.wordsForSeconds,
      });
      const raw = await client.json({
        system: systemPrompt(langKey, formatKey),
        prompt,
        maxOutputTokens: 16384,
        temperature: 0.8,
        mockFn: () => mockScenes(batch, params),
      });
      const scenes = buildScenes(raw, batch);
      written.push(...scenes);
      return scenes;
    } catch (e) {
      if (e instanceof LLMError && ['TRUNCATED', 'BAD_JSON', 'BAD_CONTENT'].includes(e.kind)) {
        lastError = e;
        console.log(`   Warning: scenes ${batch[0].id}-${batch[batch.length - 1].id}: ${e.kind}: ${e.message}`);
        if (batch.length > 1) {
          console.log('   Splitting this batch into two smaller ones...');
          const mid = Math.ceil(batch.length / 2);
          const left = await writeBatch(batch.slice(0, mid), ctx);
          const right = await writeBatch(batch.slice(mid), ctx);
          return [...left, ...right];
        }
        continue; // single scene: try once more
      }
      throw e;
    }
  }
  throw lastError;
}

// ---------- main ----------
async function main() {
  console.log('\nStep 1/2: planning the story outline...');
  const outline = await retryContent(async () => {
    const raw = await client.json({
      system: systemPrompt(langKey, formatKey),
      prompt: outlinePrompt(params),
      maxOutputTokens: 8192,
      temperature: 0.8,
      mockFn: () => mockOutline(params),
    });
    planOutline(raw); // throws if the outline is unusable
    return raw;
  });
  const plans = planOutline(outline);
  const title = str(outline.title, 150) || topic;
  const logline = str(outline.logline, 300);
  console.log(`Title: ${title}`);
  console.log(`Outline ready: ${plans.length} scenes.`);

  console.log('\nStep 2/2: writing the scenes...');
  const scenes = [];
  for (let i = 0; i < plans.length; i += batchSize) {
    const batch = plans.slice(i, i + batchSize);
    console.log(` Writing scenes ${batch[0].id}-${batch[batch.length - 1].id} of ${plans.length}...`);
    scenes.push(...(await writeBatch(batch, { plans, title })));
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const projectId = `p-${stamp}-${LANGUAGES[langKey].short}-${formatKey}`;

  const script = {
    schema_version: SCHEMA_VERSION,
    meta: {
      project_id: projectId,
      created_utc: now.toISOString(),
      topic,
      title,
      logline,
      language: langKey,
      language_code: LANGUAGES[langKey].code,
      format: formatKey,
      target_duration_seconds: targetSeconds,
      estimated_total_seconds: 0,
      scene_count: scenes.length,
      narration_word_count: 0,
      status: 'draft',
      generator: 'stage2-v1',
      models_used: mock ? [] : [...client.modelsUsed],
      notes,
    },
    scenes,
  };
  if (mock) script.meta.mock = true;
  refreshDurations(script);

  const dir = path.join(projectsDir, projectId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify(script, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'script.md'), scriptToMarkdown(script) + '\n');

  const check = validateScript(script, { strictLanguage: true });
  const m = script.meta;
  console.log(`\nSaved: ${dir}/script.json and script.md`);
  console.log(`Scenes: ${m.scene_count} | Estimated length: ${m.estimated_total_seconds}s (target ${targetSeconds}s) | Words: ${m.narration_word_count}`);
  console.log(`Requests used today: ${guard.used()} of ${maxPerDay}`);
  check.warnings.forEach((w) => console.log(`Warning: ${w}`));

  const repo = env.GITHUB_REPOSITORY;
  const branch = env.GITHUB_REF_NAME || 'main';
  const base = repo ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}` : '';
  summary(
    [
      `### ${mock ? 'Test-mode script created' : 'Script created'}`,
      '',
      `**${m.title}**`,
      '',
      `- Project folder: \`${dir}\``,
      `- Scenes: ${m.scene_count} | Estimated length: ${Math.round(m.estimated_total_seconds)}s (target ${targetSeconds}s)`,
      `- AI requests used today: ${guard.used()} of ${maxPerDay} (our own safety limit)`,
      base ? `- Read it: ${base}/blob/${branch}/${dir}/script.md` : '',
      base ? `- Edit it: ${base}/edit/${branch}/${dir}/script.json` : '',
      check.warnings.length ? `\n**Warnings:**\n${check.warnings.map((w) => `- ${w}`).join('\n')}` : '',
    ].join('\n')
  );

  if (check.errors.length) {
    check.errors.forEach((e) => console.error(`Problem: ${e}`));
    die(`The script was saved but has ${check.errors.length} problem(s). Open script.json and fix them, then the "Stage 2 - Check Script" workflow will confirm.`);
  }
}

try {
  await main();
} catch (e) {
  if (!(e instanceof LLMError)) {
    console.error(e);
    die(`Unexpected error: ${e?.message || e}`, 'Copy the red text from this log and send it to Claude.');
  }
  const hints = {
    AUTH: 'Your Gemini key was rejected. Check that the secret is named exactly GEMINI_API_KEY, has no spaces, and that the key is active in Google AI Studio.',
    USAGE_LIMIT: 'Our daily safety limit was reached. Wait until tomorrow, or start the workflow with a higher "daily_request_limit".',
    ALL_FAILED: 'All free models failed. This usually means the free daily quota is used up. Try again later (the quota resets around midnight Pacific time) or choose another model preference.',
    BLOCKED: 'The AI refused this topic or request. Try rewording the topic.',
    TRUNCATED: 'The AI answer kept getting cut off. Try a shorter video length.',
    BAD_JSON: 'The AI kept returning broken data. Run the workflow again.',
    BAD_CONTENT: 'The AI kept returning unusable text (for example the wrong script). Run the workflow again or try another model preference.',
  };
  die(`${e.kind}: ${e.message}`, hints[e.kind] || '');
}
