// Model management API extracted from tracker-view.mjs (T10 step 3).
//
// This module owns everything related to the selectable model catalog and the
// /api/models + /api/lmstudio/models + /api/model/set HTTP endpoints, plus the
// ~/.claude/settings.json two-state template switching (cloud ↔ LM Studio) that
// makes new workers pick up the chosen provider/model.
//
// It depends only on ./shared.mjs helpers (withDb / withDbWrite / respondJson /
// readJsonRequest) and runtimeConfig (lmStudioUrl, zaiBaseUrl) + the process-
// wide workerModel fallback resolved by tracker-view.mjs. No HTTP server, no
// rendering — the route strings stay in tracker-view.mjs as test anchors.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  DEFAULT_FACTORY_CONCURRENCY,
  FACTORY_CLOUD_MODELS,
  factoryModelProfile,
} from '../dist/runtime/factory-model-profiles.js';
import {
  deriveHerdrModelOptions,
  deriveHerdrTemplateModel,
  resolveHerdrTemplateForModel,
  resolveWorkerSpawnChoice,
  writeHerdrState,
} from './herdr-settings.mjs';

// The herdr worker provider spawns separate Pi instances; nothing in the
// factory runs through the Claude CLI or a cloud model API on this path.
export function isHerdrWorkerProvider(env = process.env) {
  return env.SAGA_WORKER_PROVIDER === 'herdr';
}

// Effective model_concurrency_limit to persist for a model. Under the herdr
// worker provider the workers are separate Pi instances, not calls into the
// cloud API — the model's cloud rate limit must not cap them, so the stored
// limit becomes the operator's requested concurrency. Other providers keep the
// model's own limit (behaviour unchanged).
export function effectiveModelLimit(model, requestedConcurrency, env = process.env) {
  if (isHerdrWorkerProvider(env)
      && Number.isInteger(requestedConcurrency)
      && requestedConcurrency >= 1
      && requestedConcurrency <= 10) {
    return requestedConcurrency;
  }
  return model.limit;
}

// Keep a herdr epic's stored limit equal to its operator concurrency after the
// concurrency itself changed. The engine derives effective concurrency from the
// two stored columns on every cycle, so under herdr the limit must follow the
// concurrency wherever that is written; a no-op for other providers and for
// rows that carry no model (a launch writes both columns together).
export function alignHerdrModelLimit({ withDbWrite, epicId, concurrency, env = process.env }) {
  if (!isHerdrWorkerProvider(env) || !Number.isInteger(concurrency)) return false;
  const result = withDbWrite(db => db.prepare(
    `UPDATE lifecycle_execution_controls
        SET model_concurrency_limit=?, updated_at=datetime('now')
      WHERE epic_id=? AND model_name IS NOT NULL AND model_name <> ''
        AND model_concurrency_limit<>?`,
  ).run(concurrency, epicId, concurrency));
  return result.changes > 0;
}

// Factory for THE single resolution of "which model did the operator choose":
// the admin model settings are the single point of model choice, so both
// GET /api/models and the factory start path (admin-endpoints.mjs) instantiate
// this resolver with their own DB helper + workerModel fallback. Returns the
// full facts of the most recent lifecycle_execution_controls row with a
// non-empty model_name — { id, provider, limit, effort, concurrency } — falling
// back to workerModel (id only; limit/effort from the cloud profile). Returns
// null when no model with a valid limit can be resolved.
export function createCurrentModelResolver({ withDb, workerModel }) {
  return function resolveCurrentModel() {
    let row = null;
    try {
      row = withDb(db => db.prepare(
        `SELECT model_name AS model, model_provider AS provider,
                model_concurrency_limit AS model_limit, model_effort AS effort,
                concurrency AS operator_concurrency
         FROM lifecycle_execution_controls
         WHERE model_name IS NOT NULL AND model_name <> ''
         ORDER BY updated_at DESC LIMIT 1`,
      ).get());
    } catch { /* DB busy / no rows → fall back to workerModel */ }
    const id = (typeof row?.model === 'string' && row.model.length > 0) ? row.model : workerModel;
    if (!id) return null;
    // Operator concurrency rides the same row ordering; factory default when
    // the row carries no usable value.
    const concurrency = (Number.isInteger(row?.operator_concurrency)
      && row.operator_concurrency >= 1
      && row.operator_concurrency <= 10)
      ? row.operator_concurrency
      : DEFAULT_FACTORY_CONCURRENCY;
    // Known cloud profile owns the catalog facts (limit / effort / provider).
    const profile = factoryModelProfile(id);
    if (profile) {
      return { id, provider: profile.provider, limit: profile.limit, effort: profile.effort, concurrency };
    }
    // Not a catalog profile (e.g. an LM Studio model chosen in admin) — trust
    // the stored control-row facts. Without a valid stored limit the model is
    // unusable: return null instead of inventing one.
    if (!Number.isInteger(row?.model_limit) || row.model_limit < 1 || row.model_limit > 10) return null;
    return { id, provider: row.provider || null, limit: row.model_limit, effort: row.effort ?? null, concurrency };
  };
}

export function createModelManagementApi({
  runtimeConfig,
  withDb,
  withDbWrite,
  respondJson,
  readJsonRequest,
  workerModel,
}) {
  // --- Constants --------------------------------------------------------------
  // Z.ai cloud models (subscription). Source: Z.ai GLM Coding Plan FAQ
  // (docs.z.ai/devpack/faq): all plans support GLM-5.2, GLM-5-Turbo, GLM-4.7.
  // Other GLM variants are NOT exposed on the Coding Plan endpoint — selecting
  // them produces api_retry "unknown" errors from z.ai. Limit values reflect
  // z.ai's documented rate multipliers: GLM-5.2 counts x3 in peak hours,
  // x2 off-peak; the others are x1. The limit is the per-epic concurrency
  // ceiling saga uses; NOT the prompt quota (tracked by z.ai, 80/400/1600 per 5h).
  const ZAI_MODELS = FACTORY_CLOUD_MODELS;

  // LM Studio local models (no subscription, runs on this machine). Populated
  // lazily from GET <LMSTUDIO_URL>/models (Anthropic+OpenAI-compatible server
  // built into LM Studio on port 1234). Empty until first probe — the UI shows
  // "LM Studio (офлайн)" while LMSTUDIO_ONLINE is false.
  // NOTE: this URL keeps the /v1 suffix for the /models PROBE (LM Studio's
  // OpenAI-compatible list endpoint). The settings.json ANTHROPIC_BASE_URL we
  // write for claude v2 is derived by stripping /v1 (see handleModelSet) —
  // claude v2 appends /v1 itself, so keeping it here would yield /v1/v1.
  const LMSTUDIO_URL = runtimeConfig.lmStudioUrl.replace(/\/+$/, '');
  // Snapshot of the user's original cloud settings.json — captured BEFORE the
  // first LM Studio activation, restored when switching back to zai. Path next
  // to settings.json so it travels with the user profile.
  const CLAUDE_SETTINGS_PATH = path.join(os.homedir(), '.claude', 'settings.json');
  // Two-state switching (no in-place patching of settings.json, no one-shot
  // backups): keep TWO permanent canonical templates alongside settings.json
  // and switch = copy a template onto settings.json atomically. The templates
  // are write-once: cloud is captured the first time we see a real cloud
  // settings.json, lmstudio is a generated constant. Neither is ever rewritten
  // by saga afterwards, so the cloud AUTH_TOKEN (the secret) cannot be lost to
  // a botched toggle. This replaces the old in-place patch + lazy-backup model
  // which silently corrupted tokens when settings.json was already on localhost
  // at snapshot time.
  const CLAUDE_SETTINGS_CLOUD_TPL    = path.join(os.homedir(), '.claude', 'settings.cloud.json');
  const CLAUDE_SETTINGS_LMSTUDIO_TPL = path.join(os.homedir(), '.claude', 'settings.lmstudio.json');
  // Z.ai cloud endpoint (subscription). Used as a fallback when no cloud
  // template exists yet (saga started on LM Studio config or the user never
  // had a cloud session). The endpoint is a Z.ai-wide constant; only the
  // AUTH_TOKEN is user-specific.
  const ZAI_DEFAULT_BASE_URL = runtimeConfig.zaiBaseUrl;
  // Local models have no cloud rate limit, so allow a generous concurrency.
  const LMSTUDIO_DEFAULT_LIMIT = 4;
  let LMSTUDIO_MODELS = [];     // [{ id, limit, tier:'local', provider:'lmstudio' }] — NO `effort` field: LM Studio owns its reasoning default (qwen rejects effort='xhigh'/'high'), so the runner omits --effort entirely for these.
  let LMSTUDIO_ONLINE = false;

  /**
   * Probe LM Studio's /v1/models endpoint. Updates LMSTUDIO_MODELS + LMSTUDIO_ONLINE.
   * Returns the fresh state. Idempotent; safe to call on every GET /api/lmstudio/models.
   * 3s timeout — LM Studio is local; longer means it's not running.
   */
  async function probeLmstudioModels() {
    const url = LMSTUDIO_URL + '/models';
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      const r = await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      if (!r.ok) { LMSTUDIO_ONLINE = false; LMSTUDIO_MODELS = []; return { online: false, error: `HTTP ${r.status}` }; }
      const body = await r.json();
      // OpenAI shape: { data: [{ id }] }. Tolerate { models: [{ id }] } too.
      const list = Array.isArray(body?.data) ? body.data : (Array.isArray(body?.models) ? body.models : []);
      const ids = list.map(m => m?.id).filter(id => typeof id === 'string' && id.length);
      LMSTUDIO_MODELS = ids.map(id => ({ id, limit: LMSTUDIO_DEFAULT_LIMIT, tier: 'local', provider: 'lmstudio' }));
      LMSTUDIO_ONLINE = true;
      return { online: true, models: LMSTUDIO_MODELS };
    } catch (e) {
      LMSTUDIO_ONLINE = false;
      LMSTUDIO_MODELS = [];
      return { online: false, error: e?.name === 'AbortError' ? 'timeout' : (e?.message || String(e)) };
    }
  }

  // All selectable models (cloud + local). Used by handleModelsList, handleModelSet, UI.
  function allModels() { return [...ZAI_MODELS, ...LMSTUDIO_MODELS]; }

  // Shared resolution of the admin-selected model (see createCurrentModelResolver).
  const resolveCurrentModel = createCurrentModelResolver({ withDb, workerModel });

  // Effective state of the «Воркер спавна» block (herdr-settings.mjs) for the
  // UI. Operator correction (2027-01-02): the main-page model selector stays
  // THE daily control — under provider='herdr' it is a WRITABLE proxy over
  // the spawn store: options are the models derived from the installed worker
  // templates, choosing one resolves and rewrites the template
  // (resolveHerdrTemplateForModel; parallelism untouched). Under
  // provider='claude' the model catalogue keeps full control (unchanged old
  // path).
  function workerSpawnView() {
    const choice = resolveWorkerSpawnChoice();
    if (choice.provider !== 'herdr') {
      return {
        provider: 'claude',
        writeable: true,
        template: choice.template,
        parallelism: choice.parallelism,
        model: null,
        currentModel: null,
        options: [],
      };
    }
    const derived = deriveHerdrTemplateModel(choice.template);
    const options = deriveHerdrModelOptions().map(option => ({
      model: option.model,
      templates: option.templates,
      current: option.templates.includes(choice.template),
    }));
    return {
      provider: 'herdr',
      writeable: true,
      template: choice.template,
      parallelism: choice.parallelism,
      model: derived.display,
      currentModel: derived.model,
      options,
    };
  }

  // --- GET /api/lmstudio/models ---
  // Probe LM Studio and return its live model list. The UI calls this on page
  // load (to populate the LM Studio optgroup) and on "↻ обновить" click.
  async function handleLmstudioModelsList(req, res) {
    const result = await probeLmstudioModels();
    respondJson(res, 200, { ok: true, lmstudio_url: LMSTUDIO_URL, ...result });
  }

  // --- GET /api/models ---
  function handleModelsList(req, res) {
    // Under the herdr worker provider the model catalogue is NOT a source: the
    // «Воркер спавна» template decides the agent + model. "current" reports the
    // template-derived model together with the template name. The selector IS
    // writeable (operator correction 2027-01-02): it is a proxy over the
    // spawn store — herdr_models carries the models derived from the installed
    // worker templates, and POST /api/model/set resolves a chosen model back
    // to its worker template (see handleModelSet).
    const spawn = workerSpawnView();
    if (spawn.provider === 'herdr') {
      return respondJson(res, 200, {
        ok: true,
        current: spawn.model,
        current_source: 'herdr-template',
        worker_provider: 'herdr',
        worker_template: spawn.template,
        worker_parallelism: spawn.parallelism,
        model_writeable: true,
        herdr_models: spawn.options.map(option => ({
          model: option.model,
          templates: option.templates,
          current: option.current,
        })),
        models: allModels(),
        lmstudio_online: LMSTUDIO_ONLINE,
        lmstudio_url: LMSTUDIO_URL,
      });
    }
    // current: the most recently chosen model across all episodes, resolved by
    // the shared resolver — a live read from saga.db with the process-wide
    // WORKER_MODEL (resolved from ~/.claude/settings.json at startup) as
    // fallback. Without this live read the selector would show a stale
    // start-of-process value after the user switches models, since
    // WORKER_MODEL is a const.
    const current = resolveCurrentModel()?.id || workerModel;
    respondJson(res, 200, {
      ok: true,
      current,
      models: allModels(),
      lmstudio_online: LMSTUDIO_ONLINE,
      lmstudio_url: LMSTUDIO_URL,
      worker_provider: 'claude',
      model_writeable: true,
    });
  }

  /**
   * Atomically write ~/.claude/settings.json and WAIT until the bytes are
   * durably on disk and re-readable. Returns true on success, throws on failure.
   *
   * Why this exists: the spawned claude CLI reads settings.json immediately on
   * startup, and on Windows the default fs.writeFile can return before the OS
   * has flushed the file — the next process then reads a half-written or stale
   * version and fails with 401 / unknown-model errors. The sequence below is
   * the canonical "write → fsync → readback verify" pattern:
   *
   *   1. open(path, 'w')            — truncate, get fd
   *   2. fd.write(json)             — stage bytes
   *   3. fd.sync (fsync)            — force kernel → disk
   *   4. fd.close
   *   5. read back, JSON.parse, assert the auth-relevant key matches what we
   *      wrote. If not → throw (caller surfaces 500).
   *
   * The verify step is the contract: by the time this returns, ANY process that
   * opens settings.json will see exactly what we wrote.
   */
  function atomicSettingsWrite(payload) {
    const json = JSON.stringify(payload, null, 2);
    // Step 1-4: write + fsync + close. Synchronous file ops are fine here — the
    // file is small (~2 KB) and the worker pump only fires one model/set at a
    // time. The whole point is to block until durable.
    const fd = fs.openSync(CLAUDE_SETTINGS_PATH, 'w');
    try {
      fs.writeFileSync(fd, json, 'utf8');
      fs.fsyncSync(fd);  // kernel → disk
    } finally {
      fs.closeSync(fd);
    }
    // Step 5: readback verify — the auth-relevant env values must round-trip
    // exactly. This catches torn writes and partial flushes.
    const readBack = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf8'));
    const rb = readBack?.env || {};
    const pv = payload?.env || {};
    const keys = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY',
                  'CLAUDE_CODE_ATTRIBUTION_HEADER', 'ANTHROPIC_DEFAULT_OPUS_MODEL'];
    for (const k of keys) {
      const a = rb[k], b = pv[k];
      // Treat present-but-undefined and absent as equal (both → undefined).
      if ((a ?? undefined) !== (b ?? undefined)) {
        throw new Error(`settings.json verify failed for ${k}: wrote ${JSON.stringify(b)}, read ${JSON.stringify(a)}`);
      }
    }
    return true;
  }

  /**
   * Get the canonical cloud template (settings.cloud.json). Creates it on first
   * call from the LIVE settings.json — but ONLY if that live settings.json is
   * actually a cloud config (BASE_URL not pointing at localhost). This is the
   * single moment in saga's lifetime when the user's real cloud AUTH_TOKEN is
   * captured into a permanent template; thereafter the template is never
   * overwritten, so the token cannot be lost to a later bad toggle.
   *
   * If the live settings.json is already on localhost and no cloud template
   * exists, returns null — caller decides what to do (typically: refuse to
   * switch to cloud until the user provides a token, or fall back to
   * ZAI_DEFAULT_BASE_URL with no token).
   */
  function getOrCreateCloudTemplate() {
    if (fs.existsSync(CLAUDE_SETTINGS_CLOUD_TPL)) {
      try { return JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_CLOUD_TPL, 'utf8')); }
      catch { /* corrupt template — fall through and try to recreate */ }
    }
    // Capture from live settings.json — but only if it's a cloud config.
    const live = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf8'));
    const base = (live?.env?.ANTHROPIC_BASE_URL || '').toLowerCase();
    const isLocal = base.startsWith('http://127.') || base.startsWith('http://localhost') || base.startsWith('http://[');
    if (isLocal) return null;  // can't capture a cloud template from a localhost config
    // Persist the template ONCE. Future calls short-circuit at the top.
    fs.writeFileSync(CLAUDE_SETTINGS_CLOUD_TPL, JSON.stringify(live, null, 2), 'utf8');
    return live;
  }

  /**
   * Get the canonical LM Studio template (settings.lmstudio.json). Persistent
   * file — written ONCE from the frontend selector, then never overwritten by
   * saga. No model defaults: model env vars are added by handleModelSet from
   * the frontend-supplied modelId. If settings.lmstudio.json does not exist,
   * returns a minimal skeleton with ONLY the LM Studio endpoint + auth token
   * and NO model slots (a caller that needs a model MUST set it explicitly).
   *
   * We deliberately DO NOT inherit the live settings.json env here — that was
   * the old bug: stale models from a previous run leaked into the LM Studio
   * template and overrode the frontend selector (gemma-4-26b survived even
   * after the user picked qwen3.6).
   */
  function getOrCreateLmstudioTemplate() {
    let tpl = null;
    try { tpl = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_LMSTUDIO_TPL, 'utf8')); } catch { /* not yet */ }
    if (tpl) {
      // Always refresh the endpoint (SAGA_LMSTUDIO_URL may have changed), but
      // leave model slots alone — they are owned by the frontend selector.
      tpl.env = tpl.env || {};
      tpl.env.ANTHROPIC_BASE_URL = LMSTUDIO_URL.replace(/\/v\d+\/?$/, '').replace(/\/+$/, '');
      tpl.env.ANTHROPIC_AUTH_TOKEN = 'lm-studio';
      tpl.env.ANTHROPIC_API_KEY = 'lm-studio';
      tpl.env.CLAUDE_CODE_ATTRIBUTION_HEADER = '0';
      return tpl;
    }
    // First-time skeleton: endpoint + auth only. NO ANTHROPIC_DEFAULT_*_MODEL —
    // those are set strictly from the frontend selector in handleModelSet.
    return {
      env: {
        ANTHROPIC_BASE_URL: LMSTUDIO_URL.replace(/\/v\d+\/?$/, '').replace(/\/+$/, ''),
        ANTHROPIC_AUTH_TOKEN: 'lm-studio',
        ANTHROPIC_API_KEY: 'lm-studio',
        CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
        API_TIMEOUT_MS: '3000000',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      permissions: { allow: ['*'] },
    };
  }

  // --- POST /api/model/set ---
  // Patch ~/.claude/settings.json so NEW workers (spawned after this call) read
  // the new model. Active workers keep the old model — they've already started
  // `claude -p` and won't re-read settings.json. NO engine kill, NO spawn, NO
  // restart. We only persist the model info into lifecycle_execution_controls; the
  // engine's pump loop reads `model_concurrency_limit` and uses min(concurrency, limit)
  // as the effective ceiling, so concurrency naturally converges to the new
  // model's limit as old workers finish and new ones spawn.
  function handleModelSet(req, res) {
    readJsonRequest(req, fields => {
      // Operator correction (2027-01-02): under the herdr worker provider the
      // main-page selector stays THE daily control as a WRITABLE PROXY over
      // the «Воркер спавна» store. The chosen model id (one of the models
      // derived from the installed worker templates) is resolved back to a
      // worker template — a saga-*-worker launcher first, else the generic
      // *-worker carrying that model — and written through the SAME sidecar
      // store (+ the process.env mirror so this tracker's new engine spawns
      // pick it up). Provider and worker parallelism are NOT touched. The
      // claude-side settings.json switch below is skipped entirely: a
      // settings.json change would NOT affect herdr workers but WOULD flip
      // the whole machine's claude config. Applies to NEW engine launches —
      // a running engine pinned its template at start.
      if (isHerdrWorkerProvider()) {
        const herdrModelId = (fields.model || '').toString().trim();
        if (!herdrModelId) return respondJson(res, 400, { ok:false, error:'model required' });
        const template = resolveHerdrTemplateForModel(herdrModelId);
        if (!template) {
          const available = deriveHerdrModelOptions().map(option => option.model);
          return respondJson(res, 400, {
            ok: false,
            code: 'MODEL_UNKNOWN_HERDR',
            error: 'неизвестная модель: ' + herdrModelId
              + '. Доступные модели (из шаблонов воркеров): '
              + (available.join(', ') || 'нет — шаблоны воркеров не установлены'),
            available_models: available,
          });
        }
        try {
          // Merge-patch: provider / worker_parallelism / auto_approve survive.
          writeHerdrState({ template, set_at: new Date().toISOString() });
          // New engines spawned by this tracker inherit process.env via baseEnv.
          process.env.SAGA_HERDR_WORKER_TEMPLATE = template;
        } catch (e) {
          return respondJson(res, 500, { ok:false, error:'herdr template write failed: ' + e.message });
        }
        const choice = resolveWorkerSpawnChoice();
        return respondJson(res, 200, {
          ok: true,
          model: herdrModelId,
          provider: 'herdr',
          template,
          worker_parallelism: choice.parallelism,
          note: 'Шаблон воркера переключён на ' + template
            + '. Действует на новые запуски движка. Параллелизм не изменён.',
        });
      }
      const modelId = (fields.model || '').toString().trim();
      const epicId = Number(fields.epic_id);
      if (!modelId) return respondJson(res, 400, { ok:false, error:'model required' });
      const model = allModels().find(m => m.id === modelId);
      if (!model) return respondJson(res, 400, { ok:false, error:'unknown model: ' + modelId });
      const provider = model.provider || 'zai';

      // 1. Switch ~/.claude/settings.json between the two canonical templates so
      //    NEW workers (spawned after this call) read the new model/provider.
      //    Active workers keep the old config. Under the herdr worker provider
      //    there is no Claude CLI on the worker path and no settings.json to
      //    switch (it may not exist at all) — only the durable control row is
      //    written, so the model choice survives without that file.
      //
      //    Two-state model: settings.cloud.json and settings.lmstudio.json are
      //    PERMANENT templates, written once and never overwritten by saga. A
      //    switch = atomicSettingsWrite(template → settings.json) with fsync +
      //    readback verify. This replaces the old in-place-patch + lazy-backup
      //    design, which silently corrupted the cloud AUTH_TOKEN when
      //    settings.json was already on localhost at snapshot time. The cloud
      //    template captures the user's real token the first time we see a real
      //    cloud settings.json and then freezes it forever.
      //
      //    NOTE on claude CLI v2.x (regression, anthropics/claude-code#8500):
      //    spawn-env ANTHROPIC_BASE_URL no longer overrides settings.json, and
      //    claude v2 appends '/v1' itself — so the LM Studio base URL must be
      //    WITHOUT /v1. This makes the main interactive ZCode agent follow the
      //    same provider as the episode while it runs — known side effect, no
      //    isolation possible in v2.
      if (isHerdrWorkerProvider()) {
        // no settings.json switch under herdr
      } else try {
        let payload;
        if (provider === 'lmstudio') {
          // Before we destroy the live cloud config, freeze it into the cloud
          // template (no-op if already frozen). This is the ONLY capture point.
          getOrCreateCloudTemplate();
          payload = getOrCreateLmstudioTemplate();
        } else {
          // zai: switch back to the canonical cloud template. If it exists,
          // apply the chosen cloud model alias on top. If it doesn't (saga
          // started on a localhost settings.json and no cloud session ever ran),
          // fall back to ZAI_DEFAULT_BASE_URL with no token — workers will 401
          // and the user has to populate the cloud template manually.
          const cloudTpl = getOrCreateCloudTemplate();
          if (cloudTpl) {
            payload = cloudTpl;
            delete payload.env.ANTHROPIC_API_KEY;
            delete payload.env.CLAUDE_CODE_ATTRIBUTION_HEADER;
          } else {
            // No cloud template and live settings.json is on localhost — desync.
            // Build a minimal cloud config so the user isn't stranded; the AUTH
            // token will be missing and must be set in settings.cloud.json.
            payload = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf8'));
            payload.env = payload.env || {};
            payload.env.ANTHROPIC_BASE_URL = ZAI_DEFAULT_BASE_URL;
            if (payload.env.ANTHROPIC_AUTH_TOKEN === 'lm-studio') delete payload.env.ANTHROPIC_AUTH_TOKEN;
            delete payload.env.ANTHROPIC_API_KEY;
            delete payload.env.CLAUDE_CODE_ATTRIBUTION_HEADER;
          }
        }
        // HARD RULE: the model from the selector is authoritative. No defaults,
        // no inheritance, no "leave whatever was there". All four claude model
        // slots get EXACTLY modelId. If modelId is somehow empty we already 400'd
        // above, so here it is guaranteed non-empty. This closes the bug where
        // lmstudio template kept stale gemma-4-26b after the user picked qwen3.6.
        payload.env = payload.env || {};
        payload.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = modelId;
        payload.env.ANTHROPIC_DEFAULT_SONNET_MODEL = modelId;
        payload.env.ANTHROPIC_DEFAULT_OPUS_MODEL = modelId;
        payload.env.CLAUDE_CODE_SUBAGENT_MODEL = modelId;
        // Persist the LM Studio template so the chosen model survives a tracker-
        // view restart. cloud template is already frozen separately and must not
        // be touched here.
        if (provider === 'lmstudio') {
          try {
            fs.writeFileSync(CLAUDE_SETTINGS_LMSTUDIO_TPL, JSON.stringify(payload, null, 2), 'utf8');
          } catch (e) {
            console.error('[model/set] lmstudio template persist failed:', e.message);
          }
        }
        // Block until durable + verified. Throws on torn write → 500 to caller.
        atomicSettingsWrite(payload);
      } catch (e) {
        return respondJson(res, 500, { ok:false, error:'settings.json switch failed: ' + e.message });
      }

      // 2. Upsert model info into lifecycle_execution_controls. The engine's pump
      //    loop reads model_concurrency_limit on every cycle and uses
      //    min(opts.concurrency, model_concurrency_limit) as the effective ceiling —
      //    active workers keep running on the old model, but no NEW workers spawn
      //    until the active count drops below the new limit.
      //    model_provider tells claude-runner whether to add LM Studio env to
      //    model_effort is the model-config reasoning effort (e.g. 'high'
      //    for z.ai cloud). LM Studio models have no effort field → null is
      //    written, which the runner reads as "omit --effort entirely" so the
      //    local chat template picks its own reasoning default.
      //    updated_at (the durable engine-control timestamp) doubles as the
      //    model-changed marker that /api/model/current keys off.
      let operatorConcurrency = null;
      if (epicId) {
        try {
          // The operator's concurrency for this epic feeds the herdr limit
          // override below: under herdr the stored limit must be the operator's
          // requested concurrency, not the cloud rate limit. Null when the epic
          // has no control row yet (→ the model's own limit, unchanged).
          operatorConcurrency = null;
          try {
            const existing = withDb(db => db.prepare(
              'SELECT concurrency FROM lifecycle_execution_controls WHERE epic_id = ?',
            ).get(epicId));
            if (Number.isInteger(existing?.concurrency)) operatorConcurrency = existing.concurrency;
          } catch { /* no row / DB busy → keep null */ }
          withDbWrite(db => db.prepare(
            `INSERT INTO lifecycle_execution_controls
               (epic_id, model_name, model_concurrency_limit, model_provider, model_effort)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(epic_id) DO UPDATE SET
               model_name=excluded.model_name,
               model_concurrency_limit=excluded.model_concurrency_limit,
               model_provider=excluded.model_provider,
               model_effort=excluded.model_effort,
               updated_at=datetime('now')`
          ).run(epicId, modelId, effectiveModelLimit(model, operatorConcurrency), provider, model.effort ?? null));
        } catch (e) {
          return respondJson(res, 500, { ok:false, error:'control write failed: ' + e.message });
        }
      }

      const note = isHerdrWorkerProvider()
        ? 'Herdr workers: model recorded for the epic; no Claude settings.json switch. The stored concurrency limit follows the epic concurrency.'
        : provider === 'lmstudio'
        ? `LM Studio (${LMSTUDIO_URL}). settings.json switched to the LM Studio template (atomic + fsync). Cloud config frozen in settings.cloud.json. The whole machine routes to LM Studio until you switch back to a cloud model.`
        : 'settings.json switched to the cloud template (atomic + fsync). New workers will use this model. Active workers keep the old one.';
      respondJson(res, 200, { ok: true, model: modelId, provider,
        limit: epicId ? effectiveModelLimit(model, operatorConcurrency) : model.limit, note });
    });
  }

  // LMSTUDIO_MODELS / LMSTUDIO_ONLINE are mutable `let`s that probeLmstudioModels()
  // reassigns. Exposing them as plain properties would snapshot the initial
  // values (false / []) at construction time and the UI / startup log would
  // never see updates. Use getters so modelApi.LMSTUDIO_MODELS always reflects
  // the live current state. ZAI_MODELS / lmstudioUrl are constants, so a plain
  // property is fine for them.
  return {
    handleModelsList,
    handleLmstudioModelsList,
    handleModelSet,
    probeLmstudioModels,
    workerSpawnView,
    ZAI_MODELS,
    lmstudioUrl: LMSTUDIO_URL,
    get LMSTUDIO_MODELS() { return LMSTUDIO_MODELS; },
    get LMSTUDIO_ONLINE() { return LMSTUDIO_ONLINE; },
  };
}
