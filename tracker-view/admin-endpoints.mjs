// Tracker-view administration and the one-shot "idea on a napkin" factory
// bootstrap. The factory start endpoint creates the durable aggregate, freezes
// the model route, and only then starts Product Delivery.

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';

import {
  withDb,
  withDbWrite,
  respondJson,
  esc,
  resolveDevRoot,
  devRootUnavailableError,
} from './shared.mjs';
import { ensureInitializedGitRepository } from './git-bootstrap.mjs';
import { requiresBackgroundEngine } from '../dist/runtime/orchestration-mode.js';
import { startProductLifecycleFromIdea } from '../dist/app/start-product-lifecycle-from-idea.js';
import { createFactoryLaunchStarter } from '../dist/app/product-lifecycle-run-starter.js';
import {
  decodeFactoryStartCommand,
  resolveFactoryResumeTarget,
} from '../dist/app/factory-start.js';
import {
  captureProductIdeaUrl,
  deriveReadableProjectName,
  ideaPromptView,
} from './product-idea-source.mjs';
import { DEFAULT_FACTORY_CONCURRENCY } from '../dist/runtime/factory-model-profiles.js';
import { createCurrentModelResolver, effectiveModelLimit } from './model-management.mjs';
import {
  deriveHerdrTemplateModel,
  herdrTemplateFileExists,
  herdrTemplateGroups,
  isWorkerTemplate,
  listHerdrTemplateFiles,
  resolveWorkerSpawnChoice,
  startupEnvOverrides,
  writeHerdrState,
} from './herdr-settings.mjs';

function modelEnvironment(modelId) {
  return {
    ANTHROPIC_DEFAULT_HAIKU_MODEL: modelId,
    ANTHROPIC_DEFAULT_SONNET_MODEL: modelId,
    ANTHROPIC_DEFAULT_OPUS_MODEL: modelId,
    CLAUDE_CODE_SUBAGENT_MODEL: modelId,
  };
}

function configureFactoryControl(db, epicId, model, requestedConcurrency) {
  // The row stores the operator's REQUESTED concurrency, never the capped
  // value the launch ran with: this row is also what the next start reads back
  // as the admin choice, so storing the cap would silently overwrite it.
  // model_concurrency_limit goes through effectiveModelLimit: under the herdr
  // worker provider the workers are separate Pi instances, so the model's
  // cloud rate limit must not cap them (the requested concurrency is stored).
  db.prepare(
    `INSERT INTO lifecycle_execution_controls
       (epic_id, engine_state, concurrency, model_provider, model_name,
        model_effort, model_concurrency_limit)
     VALUES (?, 'stopped', ?, ?, ?, ?, ?)
     ON CONFLICT(epic_id) DO UPDATE SET
       concurrency=excluded.concurrency,
       model_provider=excluded.model_provider,
       model_name=excluded.model_name,
       model_effort=excluded.model_effort,
       model_concurrency_limit=excluded.model_concurrency_limit,
       updated_at=datetime('now')`,
  ).run(
    epicId,
    requestedConcurrency,
    model.provider,
    model.id,
    model.effort,
    effectiveModelLimit(model, requestedConcurrency),
  );
}

// --- «Воркер спавна» block state ------------------------------------------
// The settings store (sidecar + env precedence) lives in herdr-settings.mjs —
// the ONE configuration source for the physical worker runtime. This module
// only renders it and serves it over HTTP.
function currentHerdrWorkerTemplate() {
  // Effective template: explicit env wins over the sidecar (operator override),
  // sidecar over the default — same rule as resolveWorkerSpawnChoice().
  return resolveWorkerSpawnChoice().template;
}
function listHerdrTemplates() {
  const { dir, available, files } = listHerdrTemplateFiles();
  const current = currentHerdrWorkerTemplate();
  if (!available) {
    return { dir, current, available: false, templates: [], groups: [] };
  }
  const templates = files.map(file => {
    const name = file.replace(/\.md$/i, '');
    if (!isWorkerTemplate(name)) return null;
    let description = '';
    let command = '';
    let model = null;
    let client = 'pi';
    try {
      const raw = readFileSync(path.join(dir, file), 'utf8');
      const desc = /description:\s*(.*)/.exec(raw);
      if (desc) description = desc[1].trim().slice(0, 240);
      // Whole-line capture: quoted binary paths must not swallow the flags.
      // Parse --model BEFORE truncating — real command lines exceed 200 chars.
      const cmd = /^command:[ \t]*(.+)$/m.exec(raw);
      if (cmd) {
        const fullCommand = cmd[1].trim();
        const modelMatch = /--model[= ]([^\s"]+)/i.exec(fullCommand);
        if (modelMatch) model = modelMatch[1];
        command = fullCommand.slice(0, 200);
        if (/vibe\.exe/.test(fullCommand)) client = 'vibe';
      }
    } catch { /* unreadable template — still list the name */ }
    return { name, description, command, model, client, isCurrent: name === current };
  }).filter(t => t !== null);
  templates.sort((a, b) => a.name.localeCompare(b.name));
  const safeCurrent = templates.some(t => t.isCurrent) ? current : DEFAULT_WORKER_TEMPLATE;
  if (safeCurrent !== current) {
    for (const t of templates) t.isCurrent = t.name === safeCurrent;
  }
  // The whole block state in one response: provider toggle, parallelism, the
  // derived model of the current template, and whether the tracker was started
  // with explicit env overrides (which win over this choice at restart).
  const choice = resolveWorkerSpawnChoice();
  const currentFacts = deriveHerdrTemplateModel(safeCurrent);
  return {
    dir,
    current: safeCurrent,
    available: true,
    templates,
    groups: herdrTemplateGroups(),
    provider: choice.provider,
    worker_parallelism: choice.parallelism,
    derived_model: currentFacts.display,
    env_overrides: startupEnvOverrides() || { provider: false, template: false },
    autoApprove: readVibeAutoApprove(),
  };
}

// Vibe approval policy: the ONLY client in the worker pool that shows
// permission prompts. A global `default_approval_policy` key in
// ~/.vibe/config.toml (root section) makes EVERY Vibe worker auto-approve by
// default; Pi workers never prompt (tools run under the process OS rights),
// so the toggle does not apply to them.
function vibeConfigPath() {
  return path.join(os.homedir(), '.vibe', 'config.toml');
}
function readVibeAutoApprove() {
  try {
    const raw = readFileSync(vibeConfigPath(), 'utf8');
    const m = /^default_approval_policy\s*=\s*"([^"]+)"/m.exec(raw);
    return m ? m[1] === 'auto-approve' : false;
  } catch { return false; }
}
function writeVibeAutoApprove(enabled) {
  const cfgPath = vibeConfigPath();
  let raw;
  try { raw = readFileSync(cfgPath, 'utf8'); } catch { raw = ''; }
  const value = enabled ? 'auto-approve' : 'ask';
  const line = `default_approval_policy = "${value}"`;
  const existing = /^default_approval_policy\s*=.*$/m.exec(raw);
  if (existing) {
    raw = raw.replace(existing[0], line);
  } else {
    // Insert into the ROOT section (before the first [section] header).
    const firstSection = /^\[/m.exec(raw);
    raw = firstSection
      ? raw.slice(0, firstSection.index).trimEnd() + '\n' + line + '\n\n' + raw.slice(firstSection.index)
      : raw.trimEnd() + '\n' + line + '\n';
  }
  writeFileSync(cfgPath, raw);
  return readVibeAutoApprove() === enabled;
}
function parseRequest(req, callback) {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const contentType = req.headers['content-type'] || '';
    if (contentType.includes('application/json')) {
      try {
        callback(JSON.parse(raw));
      } catch {
        callback({});
      }
      return;
    }
    callback(Object.fromEntries(new URLSearchParams(raw)));
  });
}

// Display-level name uniqueness for napkin starts: if a project with the base
// name already exists, append ' (2)', ' (3)'… Identity stays the row id —
// nothing else (repository dir, order refs) derives from this name. Must run
// inside the same write connection/transaction as the INSERTs.
export function ensureUniqueProjectName(db, baseName) {
  const taken = db.prepare('SELECT 1 FROM projects WHERE name=?');
  if (!taken.get(baseName)) return baseName;
  for (let n = 2; ; n += 1) {
    const candidate = `${baseName} (${n})`;
    if (!taken.get(candidate)) return candidate;
  }
}

export function createAdminEndpointsApi({
  runtimeConfig,
  dbPath,
  page,
  sagaApplication,
  captureIdeaSource = captureProductIdeaUrl,
  workerModel,
}) {
  // Single point of model choice: the operator's admin-selected model,
  // resolved live from the same source GET /api/models serves
  // (createCurrentModelResolver in model-management.mjs).
  const resolveCurrentModel = createCurrentModelResolver({ withDb, workerModel });

  // The ONE worker choice for a NEW engine: the «Воркер спавна» admin block.
  //   provider=herdr  → the block is authoritative: the worker model is derived
  //                     from the selected Herdr template, the parallelism
  //                     number is the concurrency source (the model-catalogue
  //                     limit does NOT apply). The catalogue value is ignored.
  //   provider=claude → unchanged old path: the admin model catalogue
  //                     (resolveCurrentModel) stays the model authority.
  function resolveStartModelChoice() {
    const spawn = resolveWorkerSpawnChoice();
    if (spawn.provider !== 'herdr') {
      const model = resolveCurrentModel();
      return model ? { ...model, spawn } : null;
    }
    const derived = deriveHerdrTemplateModel(spawn.template);
    return {
      id: derived.model || spawn.template,
      provider: 'herdr',
      limit: spawn.parallelism,
      effort: null,
      concurrency: spawn.parallelism,
      spawn,
    };
  }

  function renderAdmin(projects, flash) {
    const projectOptions = projects
      .map(project => `<option value="${project.id}">${esc(project.name)}</option>`)
      .join('');
    const header = `
      <div class="board-head">
        <a href="/" class="back">← Все проекты</a>
        <span class="cur-proj">⚙ Администрирование</span>
        <span style="flex:1"></span>
        <div class="heartbeat"><span id="hb-dot" class="hb-dot red"></span><span id="hb-txt">…</span></div>
      </div>`;

    return page('Администрирование', `
      ${header}
      ${flash ? `<div class="flash ${flash.kind || 'ok'}">${esc(flash.msg)}</div>` : ''}
      <div class="admin-wrap">
        <form class="admin-form" id="proj-form">
          <input type="hidden" name="action" value="project">
          <div class="admin-card-head"><span class="admin-ic">📦</span> Создать проект</div>
          <label class="ed-field"><span>Имя проекта *</span><input type="text" name="name" required placeholder="напр. my-new-product" autocomplete="off"></label>
          <label class="ed-field"><span>Описание</span><input type="text" name="description" placeholder="короткое описание (опц.)" autocomplete="off"></label>
          <div class="admin-hint">Статус по умолчанию: <code>active</code>. Имя должно быть уникальным.</div>
          <button type="submit" class="btn primary">➕ Создать проект</button>
        </form>

        <form class="admin-form" id="epic-form">
          <input type="hidden" name="action" value="epic">
          <div class="admin-card-head"><span class="admin-ic">🎯</span> Создать эпик</div>
          <label class="ed-field"><span>Проект *</span><select name="project_id" required>${projectOptions}</select></label>
          <label class="ed-field"><span>Имя эпика *</span><input type="text" name="name" required placeholder="напр. REQ-001-feature" autocomplete="off"></label>
          <label class="ed-field"><span>Описание</span><input type="text" name="description" placeholder="опц." autocomplete="off"></label>
          <label class="ed-field"><span>Ветка (опц.)</span><input type="text" name="branch" placeholder="напр. feature/x" autocomplete="off"></label>
          <div class="admin-hint">Создаёт только эпик. Завод автоматически не запускается.</div>
          <button type="submit" class="btn primary">➕ Создать эпик</button>
        </form>

        <form class="admin-form" id="resume-form">
          <input type="hidden" name="action" value="factory_resume">
          <div class="admin-card-head"><span class="admin-ic">▶</span> Возобновить заказ завода</div>
          <label class="ed-field"><span>Проект *</span><select name="project_id" required>${projectOptions}</select></label>
          <div class="admin-hint">Lifecycle, input и checkpoint однозначно восстанавливаются по номеру проекта.</div>
          <button type="submit" class="btn primary">Продолжить завод</button>
        </form>

        <form class="admin-form" id="herdr-template-form">
          <input type="hidden" name="action" value="herdr_template">
          <div class="admin-card-head"><span class="admin-ic">🛰</span> Воркер спавна</div>
          <div class="admin-hint">Шаблон задаёт агента и модель воркера. Действует на новые запуски движка.</div>
          <label class="ed-field" style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="worker_provider" value="herdr" style="width:auto"> <span><b>Спавн на Herdr</b> — воркеры живут в терминалах Herdr (список шаблонов: ${esc(listHerdrTemplates().dir)})</span></label>
          <label class="ed-field" style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="worker_provider" value="claude" style="width:auto"> <span><b>Спавн на Claude Code</b> — воркеры через claude CLI, модель выбирается в каталоге моделей</span></label>
          <label class="ed-field"><span>Параллелизм воркеров (1–10) *</span><input type="number" name="worker_parallelism" id="herdr-parallelism" min="1" max="10" step="1" required></label>
          <div class="admin-hint">При спавне на Herdr это число — потолок одновременных воркеров нового запуска завода (лимит каталога моделей в этом режиме не применяется).</div>
          <div id="herdr-template-section">
            <label class="ed-field"><span>Воркер (шаблон Herdr) *</span><select name="template" id="herdr-template-select" required><option value="">загрузка…</option></select></label>
            <div class="admin-hint" id="herdr-template-desc">—</div>
            <label class="ed-field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" id="herdr-auto-approve" style="width:auto"> <span>Auto-approve по умолчанию (Vibe-воркеры не ждут разрешений)</span></label>
            <div class="admin-hint">Галка пишет <code>default_approval_policy</code> в <code>~/.vibe/config.toml</code> — глобально для всех Vibe-сессий. Pi-воркеры не запрашивают разрешений в принципе.</div>
          </div>
          <div id="claude-model-section" style="display:none">
            <label class="ed-field"><span>Модель (каталог — только для Claude Code)</span><select id="claude-model-select"><option value="">загрузка…</option></select></label>
            <div class="admin-hint">Каталог моделей действует только при спавне на Claude Code. При спавне на Herdr он закрыт: модель задаёт шаблон воркера. Тот же каталог доступен в селекторе «модели» на доске проекта.</div>
          </div>
          <div class="admin-hint" id="herdr-env-note" style="display:none"></div>
          <button type="submit" class="btn primary">🛰 Применить</button>
        </form>

        <form class="admin-form" id="idea-form">
          <input type="hidden" name="action" value="factory_new">
          <div class="admin-card-head"><span class="admin-ic">🏭</span> Идея на салфетке → запустить завод</div>
          <label class="ed-field"><span>Ссылка на продуктовую идею *</span><input type="url" name="idea_url" required placeholder="https://docs.example.com/product-idea" autocomplete="off"></label>
          <div class="admin-hint">
            Завод замораживает содержимое ссылки, создаёт project + repository + epic,
            материализует immutable lifecycle input и запускает Product Delivery Lifecycle:
            <code>Discovery → Formalization → Development → Delivery</code>.
            Новая стартовая task вручную не создаётся: каждый цех сам материализует
            свои рабочие места. Завод продолжает работу, пока текущий цех не выпустит
            свой продукт либо не вернёт явный terminal/pause/human-required outcome.
          </div>
          <div class="admin-hint">Каталог заказов: <code>${esc(resolveDevRoot())}</code> — путь задаётся переменной <code>SAGA_DEV_ROOT</code> (по умолчанию D:/Development).</div>
          <button type="submit" class="btn primary">🏭 Создать и запустить завод</button>
        </form>
      </div>

      <script>
      async function postForm(form) {
        const data = new URLSearchParams(new FormData(form));
        const button = form.querySelector('button[type=submit]');
        const action = data.get('action');
        const endpoint = action === 'project'
          ? '/api/project/create'
          : action === 'factory_new' || action === 'factory_resume'
            ? '/api/factory/start'
            : '/api/epic/create';
        button.disabled = true;
        const oldText = button.textContent;
        button.textContent = action.startsWith('factory_') ? 'Запуск завода…' : 'Создание…';
        try {
          const factoryBody = action === 'factory_new'
            ? { idea_url:data.get('idea_url') }
            : { project_id:Number(data.get('project_id')) };
          const response = await fetch(endpoint, action.startsWith('factory_')
            ? { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(factoryBody) }
            : { method:'POST', body:data });
          const result = await response.json();
          if (!result.ok) {
            button.disabled = false;
            button.textContent = oldText;
            alert('Ошибка: ' + (result.error || 'неизвестная'));
            return;
          }
          if (action === 'project') {
            location.href = '/?created=' + encodeURIComponent('проект «' + (result.name || '') + '»');
            return;
          }
          if (action.startsWith('factory_')) {
            const lifecycle = result.lifecycle_run_id == null
              ? 'не подтверждён'
              : '#' + result.lifecycle_run_id;
            const message = 'Завод запущен. project=' + result.project_id
              + ' epic=' + result.epic_id
              + ' lifecycle=' + lifecycle
              + '\\nmodel=' + result.model
              + ' concurrency=' + result.concurrency;
            alert(message);
            location.href = '?project=' + result.project_id
              + '&created=' + encodeURIComponent(message);
            return;
          }
          location.href = '?project=' + result.project_id
            + '&created=' + encodeURIComponent('эпик «' + (result.name || '') + '»');
        } catch (error) {
          button.disabled = false;
          button.textContent = oldText;
          alert('Сеть: ' + error.message);
        }
      }
      document.getElementById('proj-form').addEventListener('submit', event => { event.preventDefault(); postForm(event.target); });
      document.getElementById('epic-form').addEventListener('submit', event => { event.preventDefault(); postForm(event.target); });
      document.getElementById('resume-form').addEventListener('submit', event => { event.preventDefault(); postForm(event.target); });
      document.getElementById('idea-form').addEventListener('submit', event => { event.preventDefault(); postForm(event.target); });

      // --- «Воркер спавна»: provider toggle + template + parallelism -------
      (async () => {
        const select = document.getElementById('herdr-template-select');
        const desc = document.getElementById('herdr-template-desc');
        const approve = document.getElementById('herdr-auto-approve');
        const parallelism = document.getElementById('herdr-parallelism');
        const herdrSection = document.getElementById('herdr-template-section');
        const claudeSection = document.getElementById('claude-model-section');
        const claudeModel = document.getElementById('claude-model-select');
        const envNote = document.getElementById('herdr-env-note');
        const providerRadios = Array.from(document.querySelectorAll('input[name="worker_provider"]'));
        if (!select) return;
        const checkedProvider = () => (providerRadios.find(r => r.checked) || {}).value || 'herdr';
        const syncSections = () => {
          const prov = checkedProvider();
          herdrSection.style.display = prov === 'herdr' ? '' : 'none';
          claudeSection.style.display = prov === 'claude' ? '' : 'none';
          select.disabled = prov !== 'herdr';
          parallelism.disabled = prov !== 'herdr';
        };
        providerRadios.forEach(r => r.addEventListener('change', syncSections));
        try {
          const [templatesRes, modelsRes] = await Promise.all([
            fetch('/api/herdr/templates'), fetch('/api/models'),
          ]);
          const data = await templatesRes.json();
          if (!data.ok) { desc.textContent = 'Herdr: ' + (data.error || 'список недоступен'); }
          else if (!data.available) {
            desc.textContent = 'Herdr не найден: ' + data.dir;
            select.innerHTML = '<option value="">—</option>';
          } else {
            select.innerHTML = data.templates.map(t =>
              '<option value="' + t.name + '"' + (t.isCurrent ? ' selected' : '') + '>' + t.name + ' · ' + t.client + (t.model ? ' · ' + t.model : '') + (t.isCurrent ? ' ✓' : '') + '</option>'
            ).join('');
            approve.checked = !!data.autoApprove;
            const byName = Object.fromEntries(data.templates.map(t => [t.name, t]));
            const showDesc = () => {
              const t = byName[select.value];
              desc.textContent = t && t.description ? t.description : '—';
            };
            select.addEventListener('change', showDesc); showDesc();
            const prov = data.provider === 'claude' ? 'claude' : 'herdr';
            providerRadios.forEach(r => { r.checked = r.value === prov; });
            parallelism.value = data.worker_parallelism || 1;
            if (data.env_overrides && (data.env_overrides.provider || data.env_overrides.template)) {
              envNote.textContent = 'Трекер запущен с явными переменными окружения SAGA_WORKER_PROVIDER / SAGA_HERDR_WORKER_TEMPLATE — при перезапуске они сильнее сохранённого здесь выбора.';
              envNote.style.display = '';
            }
          }
          const modelsData = await modelsRes.json();
          if (modelsData.ok && Array.isArray(modelsData.models)) {
            const zai = modelsData.models.filter(m => m.provider !== 'lmstudio');
            const lm = modelsData.models.filter(m => m.provider === 'lmstudio');
            const opt = m => '<option value="' + m.id + '"' + (m.id === modelsData.current ? ' selected' : '') + '>' + m.id + (m.limit ? ' (×' + m.limit + ')' : '') + '</option>';
            claudeModel.innerHTML =
              '<optgroup label="Z.ai (облако, подписка)">' + zai.map(opt).join('') + '</optgroup>' +
              (lm.length ? '<optgroup label="LM Studio (локально)">' + lm.map(opt).join('') + '</optgroup>' : '');
          } else {
            claudeModel.innerHTML = '<option value="">' + (modelsData.error || 'каталог недоступен') + '</option>';
          }
          syncSections();
          document.getElementById('herdr-template-form').addEventListener('submit', async event => {
            event.preventDefault();
            const button = event.target.querySelector('button[type=submit]');
            button.disabled = true; const old = button.textContent; button.textContent = 'Применение…';
            try {
              const prov = checkedProvider();
              const body = { provider: prov, worker_parallelism: Number(parallelism.value) };
              if (prov === 'herdr') body.template = select.value;
              const response = await fetch('/api/herdr/template/set', {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              });
              const result = await response.json();
              if (!result.ok) { alert('Ошибка: ' + (result.error || 'неизвестная')); return; }
              let extra = '';
              if (prov === 'herdr' && approve.checked !== undefined) {
                const a = await fetch('/api/herdr/approval/set', {
                  method: 'POST', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ auto_approve: approve.checked }),
                });
                const ar = await a.json();
                if (!ar.ok) { alert('Auto-approve: ' + (ar.error || 'ошибка')); }
                extra = ' · auto-approve=' + (approve.checked ? 'вкл' : 'выкл');
              }
              if (prov === 'claude' && claudeModel.value) {
                const m = await fetch('/api/model/set', {
                  method: 'POST', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ model: claudeModel.value }),
                });
                const mr = await m.json();
                if (!mr.ok) { alert('Модель: ' + (mr.error || 'ошибка')); }
                else { extra = ' · модель=' + mr.model; }
              }
              desc.textContent = 'Применено: provider=' + result.provider
                + (result.template ? ' · шаблон=' + result.template : '')
                + ' · параллелизм=' + result.worker_parallelism + extra
                + '. Действует на новые запуски движка.';
            } catch (error) { alert('Сеть: ' + error.message); }
            finally { button.disabled = false; button.textContent = old; }
          });
        } catch (error) { desc.textContent = 'Сеть: ' + error.message; }
      })();
      </script>`);
  }

  // --- GET /api/herdr/templates: Herdr worker-template catalogue ---------
  function handleHerdrTemplatesList(req, res) {
    try {
      respondJson(res, 200, { ok: true, ...listHerdrTemplates() });
    } catch (error) {
      respondJson(res, 500, { ok: false, error: 'fs: ' + error.message });
    }
  }

  // --- POST /api/herdr/template/set: the ONE worker-spawn write -----------
  // Persists the whole «Воркер спавна» choice — provider toggle ('herdr' |
  // 'claude'), the Herdr worker template and the worker parallelism (1..10) —
  // in the JSON sidecar (herdr-settings.mjs), then mirrors it into this
  // tracker's process env so NEW engines spawned here (they inherit
  // process.env through baseEnv) pick it up without a restart.
  //
  // Under provider='claude' the template is not used for spawning (the claude
  // CLI path + the admin model catalogue stay authoritative — old behaviour
  // preserved); the choice is still stored so switching back to herdr keeps it.
  function handleHerdrTemplateSet(req, res) {
    parseRequest(req, fields => {
      const current = resolveWorkerSpawnChoice();
      const providerRaw = (fields.provider === undefined || fields.provider === '')
        ? current.provider
        : fields.provider.toString().trim().toLowerCase();
      if (providerRaw !== 'herdr' && providerRaw !== 'claude') {
        return respondJson(res, 400, { ok:false, error:"provider должен быть 'herdr' или 'claude'" });
      }
      const parallelismRaw = fields.worker_parallelism === undefined || fields.worker_parallelism === ''
        ? current.parallelism
        : Number(fields.worker_parallelism);
      if (!Number.isInteger(parallelismRaw) || parallelismRaw < 1 || parallelismRaw > 10) {
        return respondJson(res, 400, { ok:false, error:'worker_parallelism должен быть целым 1..10' });
      }
      const templateField = (fields.template || '').toString().trim().replace(/\.md$/i, '');
      let template = current.template;
      if (templateField) {
        if (!herdrTemplateFileExists(templateField)) {
          return respondJson(res, 404, { ok:false, error: 'шаблон Herdr не найден: ' + templateField });
        }
        template = templateField;
      } else if (providerRaw === 'herdr') {
        return respondJson(res, 400, { ok:false, error:'template обязателен' });
      }
      try {
        writeHerdrState({
          provider: providerRaw,
          template,
          worker_parallelism: parallelismRaw,
          set_at: new Date().toISOString(),
        });
        // New engines spawned by this tracker inherit process.env via baseEnv.
        process.env.SAGA_WORKER_PROVIDER = providerRaw;
        if (templateField || providerRaw === 'herdr') {
          process.env.SAGA_HERDR_WORKER_TEMPLATE = template;
        }
        respondJson(res, 200, {
          ok: true,
          provider: providerRaw,
          template,
          worker_parallelism: parallelismRaw,
          note: 'Действует на новые запуски движка.',
        });
      } catch (error) {
        respondJson(res, 500, { ok:false, error: 'fs: ' + error.message });
      }
    });
  }

  // --- POST /api/herdr/approval/set: default auto-approve for Vibe workers
  function handleHerdrApprovalSet(req, res) {
    parseRequest(req, fields => {
      const enabled = fields.auto_approve === true || fields.auto_approve === 'true' || fields.auto_approve === '1';
      try {
        const ok = writeVibeAutoApprove(enabled);
        if (!ok) return respondJson(res, 500, { ok: false, error: 'readback verify failed in ~/.vibe/config.toml' });
        writeHerdrState({ auto_approve: enabled, approval_set_at: new Date().toISOString() });
        respondJson(res, 200, {
          ok: true,
          auto_approve: enabled,
          note: 'Vibe-воркеры по умолчанию ' + (enabled ? 'auto-approve (без запросов разрешений)' : 'спрашивают разрешения'),
        });
      } catch (error) {
        respondJson(res, 500, { ok: false, error: 'vibe config: ' + error.message });
      }
    });
  }

  function handleProjectCreate(req, res) {
    parseRequest(req, fields => {
      const name = (fields.name || '').toString().trim();
      const description = (fields.description || '').toString().trim();
      if (!name) {
        return respondJson(res, 400, { ok:false, error:'name обязательное поле' });
      }
      try {
        const result = withDbWrite(db => {
          const duplicate = db.prepare(
            'SELECT id FROM projects WHERE name=? COLLATE NOCASE',
          ).get(name);
          if (duplicate) return { duplicate:true };
          const info = db.prepare(
            "INSERT INTO projects (name,description,status) VALUES (?,?,'active')",
          ).run(name, description || null);
          const id = Number(info.lastInsertRowid);
          db.prepare(
            "INSERT INTO activity_log (entity_type,entity_id,action,summary) VALUES ('project',?,'created',?)",
          ).run(id, `Создан проект «${name}» через tracker-view admin`);
          return { id };
        });
        if (result.duplicate) {
          return respondJson(res, 409, { ok:false, error:`Проект «${name}» уже существует` });
        }
        respondJson(res, 200, { ok:true, id:result.id, name });
      } catch (error) {
        respondJson(res, 500, { ok:false, error:'db: ' + error.message });
      }
    });
  }

  function handleProjectArchive(req, res) {
    parseRequest(req, fields => {
      const projectId = Number(fields.project_id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return respondJson(res, 400, { ok:false, error:'project_id должен быть положительным целым' });
      }
      try {
        const result = withDbWrite(db => {
          const project = db.prepare(
            'SELECT name,status FROM projects WHERE id=?',
          ).get(projectId);
          if (!project) return { notFound:true };
          if (project.status === 'archived') {
            return { alreadyArchived:true, name:project.name };
          }
          db.prepare(
            "UPDATE projects SET status='archived',updated_at=datetime('now') WHERE id=?",
          ).run(projectId);
          db.prepare(
            "INSERT INTO activity_log (entity_type,entity_id,action,summary) VALUES ('project',?,'archived',?)",
          ).run(projectId, `Проект «${project.name}» архивирован`);
          return { name:project.name };
        });
        if (result.notFound) {
          return respondJson(res, 404, { ok:false, error:`Проект ${projectId} не найден` });
        }
        respondJson(res, 200, {
          ok:true,
          id:projectId,
          name:result.name,
          already_archived:Boolean(result.alreadyArchived),
        });
      } catch (error) {
        respondJson(res, 500, { ok:false, error:'db: ' + error.message });
      }
    });
  }

  function handleProjectDelete(req, res) {
    parseRequest(req, fields => {
      const projectId = Number(fields.project_id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return respondJson(res, 400, { ok:false, error:'project_id должен быть положительным целым' });
      }
      try {
        const result = withDbWrite(db => {
          const project = db.prepare('SELECT name FROM projects WHERE id=?')
            .get(projectId);
          if (!project) return { notFound:true };

          const live = db.prepare(
            `SELECT DISTINCT epic_id
               FROM factory_lifecycle_runs
              WHERE project_id=?
                AND status IN ('created','running','paused')`,
          ).all(projectId);
          if (live.length > 0) {
            return { lifecycleActive:live.map(row => row.epic_id) };
          }

          const checkouts = db.prepare(
            `SELECT rc.machine_id,rc.local_path
               FROM repository_checkouts rc
               JOIN project_repositories pr
                 ON pr.id=rc.project_repository_id
              WHERE pr.project_id=?`,
          ).all(projectId);
          db.prepare('DELETE FROM worker_executions WHERE project_id=?')
            .run(projectId);
          db.prepare('DELETE FROM projects WHERE id=?').run(projectId);
          db.prepare(
            "INSERT INTO activity_log (entity_type,entity_id,action,summary) VALUES ('project',?,'deleted',?)",
          ).run(projectId, `Проект «${project.name}» удалён`);
          return { name:project.name, checkouts };
        });
        if (result.notFound) {
          return respondJson(res, 404, { ok:false, error:`Проект ${projectId} не найден` });
        }
        if (result.lifecycleActive) {
          return respondJson(res, 409, {
            ok:false,
            error:'Сначала завершите или отмените Product Lifecycle. Paused run нужно resume, а не удалять.',
            running_epics:result.lifecycleActive,
          });
        }
        respondJson(res, 200, {
          ok:true,
          id:projectId,
          name:result.name,
          deregistered_checkouts:result.checkouts,
        });
      } catch (error) {
        respondJson(res, 500, { ok:false, error:'db: ' + error.message });
      }
    });
  }

  function handleAdminPurgeAllProjects(req, res) {
    parseRequest(req, () => {
      try {
        const result = withDbWrite(db => {
          const live = db.prepare(
            `SELECT DISTINCT epic_id,project_id
               FROM factory_lifecycle_runs
              WHERE status IN ('created','running','paused')`,
          ).all();
          if (live.length > 0) return { lifecycleActive:live };

          const projects = db.prepare(
            'SELECT id,name FROM projects ORDER BY id',
          ).all();
          const checkouts = [];
          const deleted = [];
          for (const project of projects) {
            checkouts.push(...db.prepare(
              `SELECT rc.machine_id,rc.local_path
                 FROM repository_checkouts rc
                 JOIN project_repositories pr
                   ON pr.id=rc.project_repository_id
                WHERE pr.project_id=?`,
            ).all(project.id));
            db.prepare('DELETE FROM worker_executions WHERE project_id=?')
              .run(project.id);
            db.prepare('DELETE FROM projects WHERE id=?').run(project.id);
            deleted.push({ id:project.id, name:project.name });
          }
          db.prepare(
            "INSERT INTO activity_log (entity_type,entity_id,action,summary) VALUES ('project',0,'purge_all',?)",
          ).run(`Удалены все проекты: ${deleted.map(item => item.name).join(', ')}`);
          return { deleted, checkouts };
        });
        if (result.lifecycleActive) {
          return respondJson(res, 409, {
            ok:false,
            error:'Нельзя очищать доску при created/running/paused lifecycle.',
            running:result.lifecycleActive,
          });
        }
        respondJson(res, 200, {
          ok:true,
          deleted:result.deleted,
          deregistered_checkouts:result.checkouts,
          note:'Глобальные policies/providers и файлы рабочих копий не удалены.',
        });
      } catch (error) {
        respondJson(res, 500, { ok:false, error:'db: ' + error.message });
      }
    });
  }

  function handleEpicCreate(req, res) {
    parseRequest(req, fields => {
      const projectId = Number(fields.project_id);
      const name = (fields.name || '').toString().trim();
      const description = (fields.description || '').toString().trim();
      const branch = (fields.branch || '').toString().trim();
      if (!projectId) {
        return respondJson(res, 400, { ok:false, error:'project_id обязательное поле' });
      }
      if (!name) {
        return respondJson(res, 400, { ok:false, error:'name обязательное поле' });
      }
      try {
        const result = withDbWrite(db => {
          const project = db.prepare('SELECT id,name FROM projects WHERE id=?')
            .get(projectId);
          if (!project) return { missing:true };
          const info = db.prepare(
            "INSERT INTO epics (project_id,name,description,branch,status,priority) VALUES (?,?,?,?,'planned','medium')",
          ).run(projectId, name, description || null, branch || null);
          const id = Number(info.lastInsertRowid);
          db.prepare(
            "INSERT INTO activity_log (entity_type,entity_id,action,summary) VALUES ('epic',?,'created',?)",
          ).run(id, `Создан эпик «${name}» в проекте «${project.name}»`);
          return { id };
        });
        if (result.missing) {
          return respondJson(res, 404, { ok:false, error:`Проект #${projectId} не найден` });
        }
        respondJson(res, 200, { ok:true, id:result.id, project_id:projectId, name });
      } catch (error) {
        respondJson(res, 500, { ok:false, error:'db: ' + error.message });
      }
    });
  }

  function handleFactoryStart(req, res) {
    parseRequest(req, async fields => {
      // The board's engine panel speaks EPIC ids (the stop/concurrency
      // endpoints are epic-scoped), while the factory-start contract accepts
      // project_id/idea_url. Normalize epic_id → project_id here at the
      // transport boundary instead of threading project ids through the
      // epic-selecting panel.
      let payload = { ...fields };
      if (payload.epic_id !== undefined && payload.project_id === undefined) {
        const epicId = Number(payload.epic_id);
        if (!Number.isSafeInteger(epicId) || epicId < 1) {
          return respondJson(res, 400, { ok:false, error:'epic_id must be a positive integer', code:'FACTORY_PROJECT_ID_INVALID' });
        }
        try {
          const epic = withDbWrite(handle =>
            handle.prepare('SELECT project_id FROM epics WHERE id=?').get(epicId));
          if (!epic) {
            return respondJson(res, 404, { ok:false, error:`Эпик #${epicId} не найден`, code:'FACTORY_PROJECT_NOT_FOUND' });
          }
          payload.project_id = epic.project_id;
          delete payload.epic_id;
        } catch (error) {
          return respondJson(res, 500, { ok:false, error:'db: ' + error.message });
        }
      }
      let command;
      try {
        command = decodeFactoryStartCommand(payload);
      } catch (error) {
        return respondJson(res, 400, { ok:false, error:error.message, code:error.code });
      }
      if (command.kind === 'resume') {
        try {
          const target = withDbWrite(db => resolveFactoryResumeTarget(db, command.projectId));
          const state = sagaApplication.startEngine({ epicId:target.epicId });
          return respondJson(res, 200, {
            ok:true,
            mode:'resume',
            project_id:target.projectId,
            epic_id:target.epicId,
            lifecycle_run_id:target.lifecycleRunId,
            engine_pid:state.pid,
            running:state.running,
          });
        } catch (error) {
          const status = error?.code === 'FACTORY_PROJECT_NOT_FOUND' ? 404 : 409;
          return respondJson(res, status, { ok:false, error:error.message, code:error.code });
        }
      }

      // Intentional NEW Factory Start for an EXISTING project (CONVEYOR v4.3 §7).
      // Same project_id + epic_id, NEW order_ref + lifecycle_run_id + workplaces.
      // The new run reuses the project's accumulated certified ReplayCapsules —
      // replay keys are semantic and stable across runs (§9). This is NOT resume
      // (which continues one existing interrupted run).
      if (command.kind === 'new_start') {
        try {
          const result = withDbWrite(db => {
            const project = db.prepare(
              'SELECT id, description FROM projects WHERE id=?',
            ).get(command.projectId);
            if (!project) {
              throw Object.assign(new Error(`project ${command.projectId} does not exist`), { code:'FACTORY_PROJECT_NOT_FOUND' });
            }
            // Reuse the project's existing epic — new Factory Start, not a new
            // product. The epic is the durable product backlog for this project.
            const epic = db.prepare(
              'SELECT id FROM epics WHERE project_id=? ORDER BY id DESC LIMIT 1',
            ).get(command.projectId);
            if (!epic) {
              throw Object.assign(new Error(`project ${command.projectId} has no epic`), { code:'FACTORY_PROJECT_NOT_FOUND' });
            }
            const epicId = epic.id;
            const orderRef = `order-${randomUUID()}`;
            db.prepare(
              `INSERT INTO factory_orders
                 (order_ref, project_id, epic_id, source_kind, state)
               VALUES (?, ?, ?, 'existing_project', 'provisioned')`,
            ).run(orderRef, command.projectId, epicId);
            return { projectId: command.projectId, epicId, orderRef };
          });
          // Start the lifecycle with the SAME idea (initiative subject) as the
          // original — projects.description holds it. Same idea + same repo +
          // same package => same semantic replay keys => Run B capsule HITs.
          const idea = withDbWrite(db => db.prepare(
            'SELECT description FROM projects WHERE id=?',
          ).get(result.projectId)).description || '';
          const mode = runtimeConfig.orchestrationMode;
          let lifecycleRunId = null;
          let lifecycleStarted = false;
          if (requiresBackgroundEngine(mode)) {
            withDbWrite(db => db.prepare(
              `UPDATE factory_orders SET state='starting', last_error=NULL,
                      updated_at=datetime('now') WHERE order_ref=?`,
            ).run(result.orderRef));
            const currentModel = resolveStartModelChoice();
            const starter = createFactoryLaunchStarter({
              dbPath,
              baseEnv: currentModel
                ? { ...process.env, ...modelEnvironment(currentModel.id) }
                : { ...process.env },
            });
            const started = await startProductLifecycleFromIdea({
              orderRef: result.orderRef,
              projectId: result.projectId,
              epicId: result.epicId,
              idea,
              initiatedBy: `factory-start:${result.orderRef}`,
              concurrency: currentModel ? currentModel.concurrency : DEFAULT_FACTORY_CONCURRENCY,
              starter,
              idempotencyKey: command.idempotencyKey,
            });
            lifecycleStarted = true;
            lifecycleRunId = started.lifecycleRunId;
          }
          return respondJson(res, 200, {
            ok:true,
            mode:'new_start',
            order_ref:result.orderRef,
            project_id:result.projectId,
            epic_id:result.epicId,
            lifecycle_started:lifecycleStarted,
            lifecycle_run_id:lifecycleRunId,
          });
        } catch (error) {
          const status = error?.code === 'FACTORY_PROJECT_NOT_FOUND' ? 404 : 500;
          return respondJson(res, status, { ok:false, error:error.message, code:error.code });
        }
      }

      // Стартовый гейт: корень проектов (resolveDevRoot) должен существовать
      // КАК КАТАЛОГ до создания repository binding / запуска. Иначе каждый
      // spawn заказа падает глубже с "Local checkout ... was not found" —
      // отказываем сразу с понятной ошибкой (каталог не auto-create'ится).
      const devRootError = devRootUnavailableError();
      if (devRootError) {
        return respondJson(res, 400, {
          ok:false,
          error:devRootError.message,
          code:devRootError.code,
        });
      }

      let source;
      try {
        source = await captureIdeaSource(command.ideaUrl);
      } catch (error) {
        return respondJson(res, 400, { ok:false, error:error.message });
      }
      // The repository DIRECTORY keeps the stable digest key (filesystem
      // identity — unchanged). The project NAME becomes human-readable: the
      // idea's first meaningful line, falling back to the digest name when
      // the source offers no readable line.
      const repoDirName = `idea-${source.digest.slice(-12)}`;
      const preferredName = deriveReadableProjectName(source) ?? repoDirName;
      const idea = ideaPromptView(source);
      // The «Воркер спавна» block is the single point of worker choice: under
      // the herdr provider it supplies template-derived model + parallelism;
      // under claude it defers to the admin model catalogue (unchanged).
      const selectedModel = resolveStartModelChoice();
      if (!selectedModel) {
        return respondJson(res, 400, { ok:false, error:'Не удалось определить текущую модель: выберите её в админ-настройках' });
      }
      const requestedConcurrency = selectedModel.concurrency;
      if (
        !Number.isInteger(requestedConcurrency)
        || requestedConcurrency < 1
        || requestedConcurrency > 10
      ) {
        return respondJson(res, 400, { ok:false, error:'concurrency должен быть целым 1..10' });
      }
      const concurrency = Math.min(
        requestedConcurrency,
        effectiveModelLimit(selectedModel, requestedConcurrency),
      );
      const localPath = path.join(resolveDevRoot(), repoDirName);

      try {
        const result = withDbWrite(db => {
          // Source bytes are provenance, not start-command idempotency (CONVEYOR
          // v4.3 §3). Matching source_digest is NO LONGER sufficient reason to
          // return an old order — an intentional new start with the same source
          // bytes is legal and must provision a new order/run. Start-command
          // idempotency lives on factory_launch_requests.idempotency_key.
          const name = ensureUniqueProjectName(db, preferredName);
          const projectInfo = db.prepare(
            "INSERT INTO projects (name,description,status) VALUES (?,?,'active')",
          ).run(name, idea);
          const projectId = Number(projectInfo.lastInsertRowid);

          const repoInfo = db.prepare(
            "INSERT INTO repositories (name,default_branch) VALUES (?,'main')",
          ).run(name);
          const repoId = Number(repoInfo.lastInsertRowid);
          db.prepare(
            `INSERT INTO project_repositories
               (project_id,repository_id,role,local_path,integration_branch,status)
             VALUES (?,?,'control',?,'main','active')`,
          ).run(projectId, repoId, localPath);

          const epicInfo = db.prepare(
            "INSERT INTO epics (project_id,name,description,status,priority) VALUES (?,?,?,'planned','high')",
          ).run(projectId, `REQ-001-${name}`, `Discovery: ${idea}`);
          const epicId = Number(epicInfo.lastInsertRowid);

          // The model route is durable before any LM task becomes claimable.
          configureFactoryControl(
            db,
            epicId,
            selectedModel,
            requestedConcurrency,
          );
          const orderRef = `order-${randomUUID()}`;
          db.prepare(
            `INSERT INTO factory_orders
               (order_ref, project_id, epic_id, source_kind, source_url,
                source_final_url, source_media_type, source_digest,
                source_body, state)
             VALUES (?, ?, ?, 'idea_url', ?, ?, ?, ?, ?, 'provisioned')`,
          ).run(
            orderRef,
            projectId,
            epicId,
            source.requestedUrl,
            source.finalUrl,
            source.mediaType,
            source.digest,
            source.body,
          );
          return { projectId, repoId, epicId, orderRef, taskId:null, name };
        });

        try {
          ensureInitializedGitRepository(localPath, result.name);
        } catch (error) {
          withDbWrite(db => db.prepare(
            `UPDATE factory_orders SET state='start_failed', last_error=?,
                    updated_at=datetime('now') WHERE order_ref=?`,
          ).run(`git bootstrap: ${error.message}`, result.orderRef));
          return respondJson(res, 500, {
            ok:false,
            project_id:result.projectId,
            order_ref:result.orderRef,
            error:`git bootstrap: ${error.message}`,
          });
        }

        const mode = runtimeConfig.orchestrationMode;
        let lifecycleStarted = false;
        let lifecycleRunId = null;
        if (requiresBackgroundEngine(mode)) {
          try {
            withDbWrite(db => db.prepare(
              `UPDATE factory_orders SET state='starting', last_error=NULL,
                      updated_at=datetime('now') WHERE order_ref=?`,
            ).run(result.orderRef));
            const starter = createFactoryLaunchStarter({
              dbPath,
              // Keep model selection scoped to this engine. Every worker also
              // receives the durable model route captured at claim time.
              baseEnv: {
                ...process.env,
                ...modelEnvironment(selectedModel.id),
              },
            });
            const started = await startProductLifecycleFromIdea({
              orderRef:result.orderRef,
              projectId:result.projectId,
              epicId:result.epicId,
              idea,
              initiatedBy:`factory-start:${result.orderRef}`,
              concurrency,
              starter,
              idempotencyKey: command.idempotencyKey,
            });
            lifecycleStarted = true;
            lifecycleRunId = started.lifecycleRunId;
          } catch (error) {
            console.error(
              `[factory-start] lifecycle start failed: ${error.message}`,
            );
            withDbWrite(db => db.prepare(
              `UPDATE factory_orders SET last_error=?,
                      updated_at=datetime('now') WHERE order_ref=?`,
            ).run(`lifecycle start: ${error.message}`, result.orderRef));
            return respondJson(res, 500, {
              ok:false,
              project_id:result.projectId,
              order_ref:result.orderRef,
              error:`lifecycle start: ${error.message}`,
            });
          }
        }

        withDbWrite(db => db.prepare(
          "INSERT INTO activity_log (entity_type,entity_id,action,summary) VALUES ('project',?,'created',?)",
        ).run(
          result.projectId,
          `Создан завод «${result.name}»: model=${selectedModel.id}, concurrency=${concurrency}`,
        ));

        respondJson(res, 200, {
          ok:true,
          mode:'new',
          order_ref:result.orderRef,
          project_id:result.projectId,
          repo_id:result.repoId,
          epic_id:result.epicId,
          task_id:result.taskId,
          orchestration_mode:mode,
          lifecycle_started:lifecycleStarted,
          lifecycle_run_id:lifecycleRunId,
          start_error:null,
          local_path:localPath,
          model:selectedModel.id,
          model_provider:selectedModel.provider,
          model_limit:selectedModel.limit,
          worker_provider:selectedModel.spawn ? selectedModel.spawn.provider : null,
          worker_template:selectedModel.spawn ? selectedModel.spawn.template : null,
          requested_concurrency:requestedConcurrency,
          concurrency,
        });
      } catch (error) {
        respondJson(res, 500, { ok:false, error:'db: ' + error.message });
      }
    });
  }

  return {
    handleProjectCreate,
    handleProjectArchive,
    handleProjectDelete,
    handleAdminPurgeAllProjects,
    handleEpicCreate,
    handleFactoryStart,
    handleHerdrTemplatesList,
    handleHerdrTemplateSet,
    handleHerdrApprovalSet,
    renderAdmin,
  };
}
