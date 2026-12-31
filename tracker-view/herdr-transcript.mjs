// Live "thoughts" of a Herdr worker for the board's worker tail.
//
// The claude runner streams stream-json events into the worker log while the
// agent works, so /api/worker/tail can show what the worker is thinking and
// doing. The Herdr runner writes its transcript into the log only at
// finalization (and on failure) — during work the log is just runner status
// lines. For a RUNNING Herdr execution the live equivalent of the stream is
// the terminal itself: `hc read <name> --lines N --json` → { text, why }.
//
// This module reads that screen/history and projects it into the same event
// shape the tail endpoint emits for claude logs (assistant text / tool_use,
// user tool_result), so the board renders both providers identically.
//
// Observation only: it never writes to the terminal (`hc send`/`hc wait` are
// not used) and never touches the worker's log file.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CACHE_MS = 2000;
const READ_TIMEOUT_MS = 8000;
const TERMINAL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// terminal name → { at, text, changedAt }
const cache = new Map();

/** Herdr runner log: `<logRoot>/herdr-<...>/task-<id>-worker-<uuid>.log`. */
export function isHerdrWorkerLog(logPath) {
  return /[/\\]task-\d+-worker-[0-9a-fA-F-]+\.log$/.test(String(logPath || ''));
}

/** Terminal name recorded by the runner in worker_executions.metadata. */
export function herdrTerminalName(metadataJson) {
  let name = null;
  try { name = JSON.parse(metadataJson || '{}')?.herdr_terminal?.name ?? null; } catch { /* unreadable metadata */ }
  return typeof name === 'string' && TERMINAL_NAME.test(name) ? name : null;
}

/** Last moment the terminal's visible text changed (0 = unknown). */
export function herdrLiveChangedAt(name) {
  return cache.get(name)?.changedAt ?? 0;
}

function resolveHc() {
  const configured = process.env.SAGA_HERDR_HC_PATH?.trim();
  if (configured) return configured;
  return process.platform === 'win32' ? 'hc.exe' : 'hc';
}

function readTerminalText(name, lines) {
  return new Promise(resolve => {
    const attempt = (hc, fallback) => {
      execFile(hc, ['read', name, '--lines', String(lines), '--json'],
        { timeout: READ_TIMEOUT_MS, windowsHide: true },
        (error, stdout) => {
          // hc.exe lives in %LOCALAPPDATA%\Programs\herdr-core; a tracker
          // started with a trimmed PATH (e.g. as an MCP child) may not have it.
          if (error && fallback && error.code === 'ENOENT' && existsSync(fallback)) return attempt(fallback, null);
          if (error) return resolve(null);
          try {
            const json = JSON.parse(stdout);
            resolve(typeof json.text === 'string' ? json.text : null);
          } catch { resolve(null); }
        });
    };
    attempt(resolveHc(), process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || '', 'Programs', 'herdr-core', 'hc.exe')
      : null);
  });
}

/**
 * Screen/history text of a Herdr terminal, or null when it cannot be read
 * (terminal closed, hc missing, execution not live). Results are cached
 * briefly: the board polls every expanded row every 3 s and several browser
 * tabs may ask for the same terminal.
 */
export async function readHerdrTerminal(name, lines = 80) {
  if (!TERMINAL_NAME.test(name || '')) return null;
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
  const text = await readTerminalText(name, lines);
  if (text == null) return null;
  const previous = cache.get(name);
  cache.set(name, { at: Date.now(), text, changedAt: previous && previous.text === text ? previous.changedAt : Date.now() });
  return text;
}

const TOOL_NAMES = new Set([
  'read', 'write', 'edit', 'bash', 'grep', 'find', 'ls', 'glob',
  'codemode', 'search_tool_functions', 'run_typescript',
]);
const COLLAPSED = /^\.\.\. \(\d+ (?:earlier|later) lines, ctrl\+o to expand\)/;
const STATUS_BAR = /^[─━]{2,}(?:\s|$)/;
const TOOK = /^Took (\S+)/;
const PATH_LIKE = /^(?:[A-Za-z]:[\\/]|\/|~\/)/;
const CODE_LIKE = /^(?:[+-]\s|["{}\[\]]|\.\.\.)/;
const SINGLE_TOKEN = /^\S+$/;
const PATH_TOOLS = new Set(['read', 'edit', 'write']);

const snippetOf = (text, max) => {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) : flat;
};

/**
 * Project terminal text into tail events. Pi renders an assistant turn as
 * text lines and a tool call as a `$ <command>` or `<tool> [args]` line
 * followed by an indented body and a closing `Took <duration>` line; the
 * status bar and the cwd footer come last. Consecutive text lines are merged
 * into one event (the screen wraps a paragraph every ~150 columns).
 *
 * The history window can cut a tool display, so a tool is also closed when
 * prose follows it without a `Took` line.
 */
export function parseHerdrTranscript(text) {
  const events = [];
  let paragraph = [];
  let tool = null; // { name, snippet, result, wrapPending, argPending }
  const flushParagraph = () => {
    if (paragraph.length) events.push({ type: 'assistant', kind: 'text', snippet: snippetOf(paragraph.join(' '), 100), subagent: false });
    paragraph = [];
  };
  const flushTool = () => {
    if (!tool) return;
    events.push({ type: 'assistant', kind: 'tool', tool: tool.name, snippet: snippetOf(tool.snippet, 80), subagent: false });
    events.push({ type: 'user', kind: 'tool_result', snippet: tool.result ? '→ ' + snippetOf(tool.result, 80) : '→ done' });
    tool = null;
  };
  const startTool = (name, snippet, argPending) => {
    flushParagraph();
    tool = { name, snippet, result: null, wrapPending: snippet.length > 0, argPending };
  };

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    // Content lines carry one leading pad column (Pi's left gutter); anything
    // still indented after removing it belongs to a tool body.
    const unpadded = rawLine.replace(/^ /, '');
    const line = unpadded.replace(/\s+$/, '');
    if (!line.trim()) { flushParagraph(); continue; }
    if (STATUS_BAR.test(line)) break; // status bar + cwd footer: nothing below is transcript
    if (COLLAPSED.test(line)) continue;

    const took = TOOK.exec(line);
    if (took) {
      flushParagraph();
      flushTool();
      continue;
    }
    const indented = /^\s/.test(unpadded);
    if (tool) {
      // A bare tool name is followed by its argument (path) on the next line.
      if (tool.argPending && !indented && PATH_LIKE.test(line)) {
        tool.snippet = line;
        tool.argPending = false;
        tool.wrapPending = true;
        continue;
      }
      // A long path/command wraps onto the next screen line as a bare token
      // or as the tail of a quoted argument (unbalanced quote so far). Path
      // fragments join directly; command words join with a space.
      const bareToken = SINGLE_TOKEN.test(line);
      const quotedOpen = (tool.snippet.match(/"/g) || []).length % 2 === 1;
      if (tool.wrapPending && !indented && (bareToken || quotedOpen)) {
        tool.snippet += (bareToken && tool.name !== 'bash' ? '' : ' ') + line;
        tool.wrapPending = bareToken || (tool.snippet.match(/"/g) || []).length % 2 === 1;
        continue;
      }
      tool.wrapPending = false;
      if (indented || CODE_LIKE.test(line)) {
        if (tool.result == null && !/^\.\.\./.test(line.trim())) tool.result = line;
        continue;
      }
      flushTool(); // prose follows a display the window cut: the tool is over
    }

    if (line.startsWith('$ ')) { startTool('bash', line.slice(2), false); continue; }
    // A tool call is a bare tool name, or read/edit/write followed by a path;
    // anything else that merely starts with a tool word is assistant prose
    // ("grep for localStorage in the input docs.").
    const call = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(\S.*))?$/.exec(line);
    if (call && TOOL_NAMES.has(call[1]) && (!call[2] || (PATH_TOOLS.has(call[1]) && PATH_LIKE.test(call[2])))) {
      startTool(call[1], call[2] || '', !call[2]);
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushTool();
  return events;
}
