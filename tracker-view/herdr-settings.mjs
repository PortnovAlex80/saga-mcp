// The «Воркер спавна» admin block is the ONE configuration source for the
// physical worker runtime of newly started engines.
//
// It owns:
//   1. The persisted settings sidecar (herdr-template.json next to the DB-owned
//      checkpoint area) — extended with the provider toggle and the worker
//      parallelism: { template, provider, worker_parallelism, auto_approve }.
//   2. The precedence rule between that persisted choice and the tracker
//      environment (see resolveWorkerSpawnChoice / pinWorkerSpawnEnv).
//   3. Deriving the worker MODEL from the selected Herdr template file
//      (parse `--model <id>` from the `command:` frontmatter line; fall back to
//      the template description). Under the Herdr provider the template — not
//      the admin model catalogue — decides the agent + model of a worker,
//      and the main-page model selector is a writable proxy over this store:
//      its options are the models derived from the installed worker templates
//      (deriveHerdrModelOptions), and a choice resolves back to a template
//      (resolveHerdrTemplateForModel) written through the same sidecar.
//
// Precedence (operator decision 2027-01-02):
//   - An EXPLICIT env var (SAGA_WORKER_PROVIDER / SAGA_HERDR_WORKER_TEMPLATE)
//     at tracker start wins over the persisted choice.
//   - A tracker started WITHOUT those env vars must use the persisted choice
//     (pinWorkerSpawnEnv pins it into process.env) — this also fixes the old
//     pitfall where a hand restart silently fell back to the claude provider.
//   - An admin POST always updates BOTH the sidecar and the live process env,
//     so the choice applies to new engine spawns without a tracker restart.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_FACTORY_CONCURRENCY } from '../dist/runtime/factory-model-profiles.js';

export const DEFAULT_WORKER_TEMPLATE = 'saga-worker-nano';
export const WORKER_PROVIDERS = ['herdr', 'claude'];

// --- Paths -----------------------------------------------------------------
export function herdrTemplatesDir(env = process.env) {
  return env.HERDR_TEMPLATES_DIR
    || path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'herdr-core', 'templates');
}

export function herdrStatePath(env = process.env) {
  // Keep the sidecar next to the checkpoint store root (DB-owned area).
  const storeRoot = env.SAGA_FACTORY_CHECKPOINT_STORE
    || path.join(os.homedir(), '.zcode', 'factory-checkpoints');
  return path.join(path.dirname(storeRoot), 'herdr-template.json');
}

// --- Sidecar store ----------------------------------------------------------
// Tolerant read: any failure (missing file, corrupt JSON, wrong shape) yields {}
// so the resolution below can fall back to env/default behaviour.
export function readHerdrState(env = process.env) {
  try {
    const saved = JSON.parse(readFileSync(herdrStatePath(env), 'utf8'));
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

// Merge-patch write: preserves keys the caller did not pass (auto_approve is
// owned by POST /api/herdr/approval/set and must survive template writes).
export function writeHerdrState(patch, env = process.env) {
  const statePath = herdrStatePath(env);
  mkdirSync(path.dirname(statePath), { recursive: true });
  const merged = { ...readHerdrState(env), ...patch };
  writeFileSync(statePath, JSON.stringify(merged, null, 2));
  return merged;
}

// --- Template file facts ----------------------------------------------------
// Pure parse of one Herdr template .md. The `command:` frontmatter line names
// the agent binary + flags; `--model <id>` inside it is the worker model. The
// whole line is captured (the old capture stopped at the last quote, losing
// every flag after quoted binary paths like "C:/.../node.exe").
export function parseHerdrTemplateFile(raw) {
  const desc = /description:\s*(.*)/.exec(raw);
  const description = desc ? desc[1].trim().slice(0, 240) : '';
  const cmd = /^command:[ \t]*(.+)$/m.exec(raw);
  const fullCommand = cmd ? cmd[1].trim() : '';
  // Parse --model BEFORE truncating — real command lines exceed 400 chars
  // (absolute binary paths eat the budget before the flags).
  const modelMatch = /--model[= ]([^\s"]+)/i.exec(fullCommand);
  return {
    description,
    command: fullCommand.slice(0, 400),
    model: modelMatch ? modelMatch[1] : null,
    client: /vibe\.exe/.test(fullCommand) ? 'vibe' : 'pi',
  };
}

// Read + parse one template by name. `available:false` when the catalogue or
// the file is unreadable — the name is still the spawn truth.
export function herdrTemplateFacts(name, env = process.env) {
  const file = path.join(herdrTemplatesDir(env), name + '.md');
  try {
    return { name, available: true, ...parseHerdrTemplateFile(readFileSync(file, 'utf8')) };
  } catch {
    return { name, available: false, description: '', command: '', model: null, client: 'pi' };
  }
}

// The operator-facing model label of a template: the parsed `--model <id>`,
// falling back to the template description (truncated for display), then to the
// template name itself.
export function deriveHerdrTemplateModel(name, env = process.env) {
  const facts = herdrTemplateFacts(name, env);
  const display = facts.model
    || (facts.description ? facts.description.slice(0, 120) : '')
    || name;
  return { model: facts.model, description: facts.description, display };
}

// --- Model catalogue derived from the installed worker templates ------------
// Operator correction (2027-01-02): the main-page model selector must stay
// THE daily control, not a disabled display. Under the herdr provider it
// becomes a WRITABLE PROXY over this store: its options are the distinct
// models parsed from the installed worker templates, and choosing one
// resolves — and rewrites — the worker template through this same store
// (parallelism untouched). The single source of truth stays here.

// One option per DISTINCT `--model <id>` across the installed worker
// templates (`*-worker.md`, saga-worker-nano included; non-worker templates
// never enter; templates without a parseable model contribute nothing).
// Deterministic shape: template lists and models sorted alphabetically.
export function deriveHerdrModelOptions(env = process.env) {
  const { available, files } = listHerdrTemplateFiles(env);
  if (!available) return [];
  const byModel = new Map();
  for (const file of files) {
    const name = file.replace(/\.md$/i, '');
    if (!isWorkerTemplate(name)) continue;
    const facts = herdrTemplateFacts(name, env);
    if (!facts.available || !facts.model) continue;
    if (!byModel.has(facts.model)) byModel.set(facts.model, []);
    byModel.get(facts.model).push(name);
  }
  return [...byModel.entries()]
    .map(([model, templates]) => ({ model, templates: templates.sort() }))
    .sort((a, b) => a.model.localeCompare(b.model));
}

// Model → worker template resolution (the selector proxy rule):
//   1. prefer a `saga-*-worker` launcher template carrying that model, when
//      installed;
//   2. otherwise the first (alphabetically) generic `*-worker` template
//      carrying that model.
// Returns the template name, or null when no installed worker template
// carries the model (unknown selector id → the caller answers HTTP 400).
export function resolveHerdrTemplateForModel(model, env = process.env) {
  const wanted = (model || '').toString().trim();
  if (!wanted) return null;
  const option = deriveHerdrModelOptions(env).find(o => o.model === wanted);
  if (!option) return null;
  const sagaLauncher = option.templates.find(name => /^saga-.+-worker$/.test(name));
  return sagaLauncher || option.templates[0];
}

// --- Effective choice -------------------------------------------------------
// Effective configuration of the «Воркер спавна» block. Sources, strongest
// first: explicit env → persisted sidecar → defaults. Under provider='claude'
// the template/parallelism are carried for the UI but the admin model
// catalogue remains the model authority (old path, unchanged).
export function resolveWorkerSpawnChoice(env = process.env) {
  const persisted = readHerdrState(env);

  const providerRaw = (env.SAGA_WORKER_PROVIDER || '').trim();
  const providerLower = providerRaw.toLowerCase();
  const provider = providerLower === 'herdr' ? 'herdr' : 'claude';
  const providerSource = providerRaw ? 'env' : (persisted.provider ? 'persisted' : 'default');

  const templateEnv = (env.SAGA_HERDR_WORKER_TEMPLATE || '').trim();
  const template = templateEnv
    || (typeof persisted.template === 'string' && persisted.template ? persisted.template : '')
    || DEFAULT_WORKER_TEMPLATE;
  const templateSource = templateEnv ? 'env' : (persisted.template ? 'persisted' : 'default');

  const persistedParallelism = persisted.worker_parallelism;
  const parallelism = Number.isInteger(persistedParallelism)
    && persistedParallelism >= 1
    && persistedParallelism <= 10
    ? persistedParallelism
    : DEFAULT_FACTORY_CONCURRENCY;

  return {
    provider,
    providerRaw: providerRaw || null,
    providerSource,
    template,
    templateSource,
    parallelism,
  };
}

// Provenance of the STARTUP env (did the operator pin the env explicitly when
// the tracker launched?). Recorded by pinWorkerSpawnEnv; surfaced by
// GET /api/herdr/templates so the admin UI can warn that a restart will prefer
// the explicit env over the persisted choice.
let _startupEnvOverrides = null;
export function startupEnvOverrides() {
  return _startupEnvOverrides;
}

// Tracker-startup pinning: the persisted choice becomes the process env ONLY
// for variables the operator did NOT set explicitly. After this call the env is
// always complete, so every engine spawned by this tracker (baseEnv =
// { ...process.env }) inherits the effective choice.
export function pinWorkerSpawnEnv(env = process.env) {
  const explicitEnv = {
    provider: Boolean((env.SAGA_WORKER_PROVIDER || '').trim()),
    template: Boolean((env.SAGA_HERDR_WORKER_TEMPLATE || '').trim()),
  };
  _startupEnvOverrides = explicitEnv;
  const persisted = readHerdrState(env);
  if (!explicitEnv.provider) {
    env.SAGA_WORKER_PROVIDER = persisted.provider === 'herdr' ? 'herdr' : 'claude';
  }
  if (!explicitEnv.template && typeof persisted.template === 'string' && persisted.template) {
    env.SAGA_HERDR_WORKER_TEMPLATE = persisted.template;
  }
  return { ...resolveWorkerSpawnChoice(env), explicitEnv };
}

// --- Template catalogue (worker names only) ---------------------------------
export function herdrTemplateGroups() {
  return [
    { label: 'Saga воркеры (заводской контракт)', match: name => name.startsWith('saga-worker') },
    { label: 'Облачные воркеры (GLM)', match: name => name.startsWith('glm-') },
    { label: 'Локальные воркеры (Nano/Musa/Seppia)', match: name => /^(nano-hard|musa-regular|bandit|sparkle|muse|seppia|glimmer)-?/.test(name) },
  ];
}

export function isWorkerTemplate(name) {
  // Workers only — one flat list, no agents. The worker NAME defines its
  // agent + LLM (hc run <template>). Non-worker templates (interactive
  // agents, bare clients, coordinator-era artifacts) never enter the list.
  return /-worker$/.test(name) || name === 'saga-worker-nano';
}

export function listHerdrTemplateFiles(env = process.env) {
  const dir = herdrTemplatesDir(env);
  try {
    return {
      dir,
      available: true,
      files: readdirSync(dir).filter(f => f.toLowerCase().endsWith('.md')),
    };
  } catch {
    return { dir, available: false, files: [] };
  }
}

export function herdrTemplateFileExists(name, env = process.env) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) return false;
  return existsSync(path.join(herdrTemplatesDir(env), name + '.md'));
}
