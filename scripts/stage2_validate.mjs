// ============================================================
// Stage 2 - Script checker
// Usage:
//   node stage2_validate.mjs projects/<id>/script.json [more files...]
//   node stage2_validate.mjs --all
//   node stage2_validate.mjs --project <project-folder-name>
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { validateScript } from './stage2_lib.mjs';

const args = process.argv.slice(2);
const projectsDir = process.env.PROJECTS_DIR || 'projects';
let files = [];

if (args[0] === '--all') {
  if (fs.existsSync(projectsDir)) {
    for (const d of fs.readdirSync(projectsDir).sort()) {
      const f = path.join(projectsDir, d, 'script.json');
      if (fs.existsSync(f)) files.push(f);
    }
  }
} else if (args[0] === '--project') {
  const name = args[1] || '';
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    console.error('Project name may only contain letters, numbers, - and _.');
    process.exit(1);
  }
  files = [path.join(projectsDir, name, 'script.json')];
} else {
  files = args.filter(Boolean);
}

const summaryFile = process.env.GITHUB_STEP_SUMMARY;
const out = [];
const log = (s = '') => {
  console.log(s);
  out.push(s);
};

if (files.length === 0) {
  log('No script files to check.');
  if (summaryFile) fs.appendFileSync(summaryFile, 'No script files to check.\n');
  process.exit(0);
}

const fmt = (sec) => `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}`;
let anyErrors = false;

for (const file of files) {
  log(`\n## ${file}`);
  if (!fs.existsSync(file)) {
    log('This file does not exist (maybe it was deleted). Skipped.');
    continue;
  }
  let script;
  try {
    script = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    anyErrors = true;
    log(`PROBLEM: This is not valid JSON, so nothing else can be checked. (${e.message})`);
    log('Tip: a missing comma, a missing quote or an extra comma at the end of a list is the usual cause.');
    console.log(`::error file=${file}::Not valid JSON: ${e.message}`);
    continue;
  }
  const r = validateScript(script, { strictLanguage: false });
  const meta = script.meta || {};
  if (r.errors.length) anyErrors = true;

  log(`Title: ${meta.title ?? '(none)'}`);
  log(`Status: ${meta.status ?? '(none)'}${meta.status === 'draft' ? '  (change to "approved" when you are happy with the script)' : ''}`);
  log(`Estimated length: ${fmt(r.totalSeconds)} (target ${fmt(Number(meta.target_duration_seconds) || 0)})`);
  if (r.perScene.length) {
    log('');
    log('| Scene | Type | Words | Seconds | Title |');
    log('|---|---|---|---|---|');
    for (const s of r.perScene) log(`| ${s.id} | ${s.type} | ${s.words} | ${s.seconds} | ${s.title} |`);
    log('');
  }
  if (r.errors.length === 0) log('RESULT: OK. No problems found.');
  else {
    log(`RESULT: ${r.errors.length} problem(s) must be fixed:`);
    r.errors.forEach((e) => {
      log(`- ${e}`);
      console.log(`::error file=${file}::${e}`);
    });
  }
  if (r.warnings.length) {
    log('Warnings (not blocking):');
    r.warnings.forEach((w) => {
      log(`- ${w}`);
      console.log(`::warning file=${file}::${w}`);
    });
  }
}

if (summaryFile) {
  try {
    fs.appendFileSync(summaryFile, out.join('\n') + '\n');
  } catch {
    /* optional */
  }
}
process.exit(anyErrors ? 1 : 0);
