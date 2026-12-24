import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const PLUGIN_VERSION = '2.2.0';
const DEFAULT_MODEL = process.env.CODEX_DEFAULT_MODEL || 'gpt-6.3-astra';
const DEFAULT_REASONING_EFFORT = process.env.CODEX_DEFAULT_REASONING_EFFORT || 'medium';
const DEFAULT_WEB_SEARCH = process.env.CODEX_DEFAULT_WEB_SEARCH || 'disabled';
const DEFAULT_VERBOSITY = process.env.CODEX_DEFAULT_VERBOSITY || 'low';
const DEFAULT_AUTO_ROTATE_TOKENS = Math.max(
  32_000,
  Number(process.env.CODEX_AUTO_ROTATE_TOKENS) || 185_000
);
const LONG_CONTEXT_WINDOW = 1_050_000;
const LONG_CONTEXT_AUTO_COMPACT = 900_000;
const LONG_CONTEXT_AUTO_ROTATE = 750_000;
const OFFICIAL_LONG_CONTEXT_WINDOW = 872_000;
const OFFICIAL_LONG_CONTEXT_AUTO_COMPACT = 780_000;
const OFFICIAL_LONG_CONTEXT_AUTO_ROTATE = 680_000;
const DEFAULT_CONTEXT_WINDOW = 272_000;
const MAX_TIMEOUT_SEC = 28_800; // up to 8h for persistent mode runs
const MAX_COMMANDS_LIMIT = 1000;
const PERSISTENT_DEFAULT_TIMEOUT_SEC = 3600;
const PERSISTENT_DEFAULT_MAX_COMMANDS = 300;

const DEFAULT_LANE_IDLE_MINUTES = Math.max(
  5,
  Number(process.env.CODEX_LANE_IDLE_MINUTES) || 45
);
const DEFAULT_MAX_COMMANDS = Math.min(
  MAX_COMMANDS_LIMIT,
  Math.max(5, Number(process.env.CODEX_DEFAULT_MAX_COMMANDS) || 120)
);
const DEFAULT_LANE_RETENTION_HOURS = Math.max(
  1,
  Number(process.env.CODEX_LANE_RETENTION_HOURS) || 24
);
const DEFAULT_MAX_STORED_LANES = Math.max(
  10,
  Number(process.env.CODEX_MAX_STORED_LANES) || 40
);
const DEFAULT_MAX_STORED_JOBS = Math.max(
  20,
  Number(process.env.CODEX_MAX_STORED_JOBS) || 200
);
const DEFAULT_MAX_IDENTICAL_FAILS = 4;
const DEFAULT_MAX_CONSECUTIVE_RECONNECTS = Math.max(
  4,
  Number(process.env.CODEX_MAX_CONSECUTIVE_RECONNECTS) || 15
);

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const VALID_SANDBOXES = new Set(['read-only', 'workspace-write', 'danger-full-access']);
const VALID_WEB_SEARCH = new Set(['disabled', 'cached', 'indexed', 'live']);
const VALID_IMAGE_DETAIL = new Set(['auto', 'low', 'high', 'original']);
const VALID_VERBOSITY = new Set(['low', 'medium', 'high']);

const PROFILE_TO_EFFORT = {
  fast: 'low',
  worker: 'low',
  balanced: 'medium',
  logic: 'medium',
  default: 'medium',
  heavy: 'high',
  deep: 'high',
  xhigh: 'xhigh',
  max: 'max',
  ultra: 'ultra',
  persistent: 'persistent',
};

const NATIVE_AUDIO_EXTS = new Set(['.wav', '.mp3']);
const TRANSCODABLE_AUDIO_EXTS = new Set(['.m4a', '.ogg', '.flac', '.aac', '.opus', '.wma', '.webm']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);

// Strip Codex desktop plugins/UI features (cuts cold input tokens substantially)
// Note: code_mode_host, view_image, unified_image_budget, compaction_image_budget, unified_exec, shell_snapshot remain ON.
const DISABLED_BLOAT_FEATURES = [
  'plugins',
  'plugin_sharing',
  'apps',
  'browser_use',
  'computer_use',
  'goals',
  'multi_agent',
  'tool_suggest',
  'remote_plugin',
  'pets',
  'pets_creation',
  'in_app_browser',
  'in_app_chat',
  'in_app_dictation',
  'in_app_local_automation',
  'in_app_updates',
  'in_app_voice',
];

// Additional stable bloat features introduced in codex-cli 0.180+
const DISABLED_BLOAT_FEATURES_0180 = [
  'browser_use_external',
  'browser_use_full_cdp_access',
  'browser_annotation_api',
  'defer_goal_tools',
  'hooks',
  'external_agent_memory_import',
  'model_catalog_in_context',
  'model_catalog_lookup',
  'sleep_tool',
  'workspace_dependencies',
  'tui_extensions_statusline',
  'tui_multi_backend',
  'tui_workspace',
];

const ENABLED_LEAN_FEATURES = [
  'skip_host_skill_discovery',
  'omit_skill_descriptions',
];

function parseCliVersion(versionStr) {
  if (!versionStr) return null;
  const m = String(versionStr).match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    raw: String(versionStr).trim(),
  };
}

function isCliAtLeast(ver, major, minor, patch = 0) {
  if (!ver) return false;
  if (ver.major !== major) return ver.major > major;
  if (ver.minor !== minor) return ver.minor > minor;
  return ver.patch >= patch;
}

function normalizeViewedImagePath(rawPath) {
  if (!rawPath) return null;
  const s = String(rawPath).trim();
  if (!s) return null;
  if (/^file:\/\//i.test(s)) {
    try {
      return fileURLToPath(s);
    } catch {
      return s;
    }
  }
  return s;
}

function parseConfiguredMcpServers(cfgPath) {
  const names = new Set(['node_repl']);
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const re = /^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm;
    let m;
    while ((m = re.exec(raw)) !== null) {
      if (m[1]) names.add(m[1]);
    }
  } catch {}
  return [...names];
}

const IGNORED_FS_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  'target',
]);

// Real-time command circuit-breaker patterns (blocked unless allow_destructive=true)
const DANGEROUS_COMMAND_RULES = [
  { name: 'git_reset_hard', re: /\bgit\s+reset\s+--hard\b/i },
  { name: 'git_clean_force', re: /\bgit\s+clean\b[^\n]*-[a-z]*f/i },
  { name: 'git_push_force', re: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f\b)/i },
  { name: 'git_wipe_worktree', re: /\bgit\s+(?:checkout\s+--\s*\.|restore\s+(?:--staged\s+)?\.)(?:\s|$)/i },
  { name: 'git_branch_force_delete', re: /\bgit\s+branch\s+-D\b/ },
  { name: 'rm_rf_dangerous_root', re: /(?:^|[;&|]\s*)rm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/|~|\.\.(?:\/|\s|$)|['"]?\.['"]?(?:\s|$))/i },
  { name: 'ps_remove_item_root', re: /\bRemove-Item\b[^\n]*-Recurse[^\n]*-Force[^\n]*\s+['"]?(?:\.|\\|\/|~|\.\.|[A-Za-z]:\\)['"]?(?:\s|$)/i },
  { name: 'win_rd_root', re: /(?:^|[;&|]\s*)(?:rd|rmdir)\s+\/s\s+\/q\s+['"]?(?:\.|\\|\.\.|[A-Za-z]:\\)['"]?(?:\s|$)/i },
  { name: 'sensitive_dotfile_mutation', re: /(?:Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|\brm\s|\bdel\s|\bmv\s|>\s*)[^\n]*(?:\.codex|\.gemini|\.ssh|\.aws)[\\/]/i },
  { name: 'remote_pipe_exec', re: /\b(?:curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\|\s*(?:sh|bash|pwsh|powershell|iex|Invoke-Expression)\b/i },
  { name: 'package_publish', re: /\b(?:npm|pnpm|yarn)\s+publish\b/i },
  { name: 'windows_registry_edit', re: /\breg\s+(?:add|delete)\b/i },
  {
    name: 'system_destructive_cmd',
    re: /(?:^|[;&|\r\n'"]\s*)(?:sudo\s+)?(?:shutdown(?:\.exe)?(?=\s+(?:\/[srhatf]|-[srhtP]|now|\+?\d+)|\s*(?:$|['";&|\r\n]))|(?:restart-computer|stop-computer|format-volume|diskpart(?:\.exe)?)(?=\s|$|['";&|\r\n]))/im,
  },
];

function checkDangerousCommand(command) {
  if (!command || typeof command !== 'string') return null;
  for (const rule of DANGEROUS_COMMAND_RULES) {
    if (rule.re.test(command)) {
      return rule.name;
    }
  }
  return null;
}

function validateTaskText(raw) {
  if (typeof raw !== 'string') {
    throw new Error('Work order text is required (pass a non-empty `task` string).');
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') {
    throw new Error('Work order text is empty or invalid (received empty/undefined task).');
  }
  return trimmed;
}

function classifyStreamError(message) {
  const text = String(message || '').trim();
  const isReconnect = /^Reconnecting\.\.\./i.test(text);
  const nonRetryable =
    /insufficient\s+balance|401\s+unauthorized|invalid_api_key|account_deactivated|billing_hard_limit|quota_exceeded/i.test(
      text
    );
  return { text, isReconnect, nonRetryable };
}

function isTransientTempPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/');
  if (!norm) return false;
  const segments = norm.split('/');
  const base = segments[segments.length - 1];
  if (!base) return false;
  if (segments.some((s) => s === '__pycache__')) return true;
  if (base.startsWith('~$') || base.startsWith('.~lock.')) return true;
  if (/^ST_[0-9a-f]+_\d+\.tmp$/i.test(base)) return true;
  if (/\.(?:tmp|temp|swp|swo|pyc|pyo)$/i.test(base)) return true;
  const lower = base.toLowerCase();
  if (lower === '.ds_store' || lower === 'thumbs.db' || lower === 'desktop.ini') return true;
  return false;
}

function toTomlPath(p) {
  return String(p).replace(/\\/g, '/');
}

function normalizeCwdKey(cwd) {
  const norm = path.resolve(cwd).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function normalizeRelPath(p, cwd) {
  let raw = String(p || '').trim();
  if (!raw) return '';
  if (cwd && path.isAbsolute(raw)) {
    const rel = path.relative(cwd, raw);
    raw = rel;
  }
  raw = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return raw;
}

function comparePathStr(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function globToRegex(pattern) {
  const norm = comparePathStr(String(pattern).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''));
  const escaped = norm.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const rx = escaped
    .replace(/\*\*\//g, '(?:.+/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${rx}$`);
}

function pathMatchesPattern(relPath, pattern, cwd) {
  const target = comparePathStr(normalizeRelPath(relPath, cwd));
  const pat = comparePathStr(normalizeRelPath(pattern, cwd));
  if (!target || !pat) return false;
  if (pat === '.' || pat === '*' || pat === '**') return true;
  if (pat.includes('*') || pat.includes('?')) {
    return globToRegex(pat).test(target);
  }
  return target === pat || target.startsWith(`${pat}/`);
}

function pathMatchesAny(relPath, patterns, cwd) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  return patterns.some((pat) => pathMatchesPattern(relPath, pat, cwd));
}

function patternsOverlap(patA, patB, cwd) {
  const a = comparePathStr(normalizeRelPath(patA, cwd));
  const b = comparePathStr(normalizeRelPath(patB, cwd));
  if (!a || !b) return false;
  if (a === '.' || b === '.' || a === '**' || b === '**') return true;
  if (a === b) return true;
  if (!a.includes('*') && !b.includes('*')) {
    return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  }
  return pathMatchesPattern(a, b, cwd) || pathMatchesPattern(b, a, cwd);
}

function sha256Short(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 12);
}

function fileHashShort(filePath) {
  try {
    return sha256Short(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return 'none';
  }
}

function truncateText(text, maxLen = 400) {
  if (typeof text !== 'string') return '';
  if (text.length <= maxLen) return text;
  const half = Math.max(40, Math.floor(maxLen / 2) - 18);
  return `${text.slice(0, half)}\n...[+${text.length - maxLen}c]...\n${text.slice(-half)}`;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  try {
    const tmp = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    } catch {}
  }
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } else {
      process.kill(pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }, 1500).unref();
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

function execQuick(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: opts.timeout ?? 8000,
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 2 * 1024 * 1024,
    });
    return opts.preserveLeadingSpace ? out.replace(/[\r\n]+$/, '') : out.trim();
  } catch {
    return null;
  }
}

function findExecutable(name) {
  const lookup =
    process.platform === 'win32'
      ? execQuick('where.exe', [name])
      : execQuick('which', [name]);
  if (!lookup) return null;
  const first = lookup.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return first && fs.existsSync(first) ? first : null;
}

function enrichCatalogModels(models) {
  if (!Array.isArray(models)) return [];
  return models.map((m) => {
    if (!m || typeof m !== 'object') return m;
    const slug = String(m.slug || '').toLowerCase();
    const isModernGpt6 = /^gpt-6(\.\d+)?-(astra|sol|terra|luna)/.test(slug);
    if (!isModernGpt6) return m;

    const isAstra = slug.includes('astra');
    const is63Astra = slug === 'gpt-6.3-astra';
    const existingModalities = Array.isArray(m.input_modalities) ? [...m.input_modalities] : ['text', 'image'];
    if (isAstra && !existingModalities.includes('audio')) {
      existingModalities.push('audio');
    }

    const enriched = {
      ...m,
      shell_type: m.shell_type === 'unified_exec' ? m.shell_type : 'unified_exec',
      apply_patch_tool_type: m.apply_patch_tool_type || 'freeform',
      supports_parallel_tool_calls: true,
      supports_image_detail_original: true,
      supports_search_tool: true,
      web_search_tool_type: m.web_search_tool_type || 'text_and_image',
      support_verbosity: true,
      default_verbosity: m.default_verbosity || 'low',
      input_modalities: existingModalities,
      truncation_policy:
        m.truncation_policy?.mode === 'tokens'
          ? m.truncation_policy
          : { mode: 'tokens', limit: 10000 },
    };
    if (is63Astra) {
      enriched.max_context_window = Math.max(Number(m.max_context_window || 0), LONG_CONTEXT_WINDOW);
    }
    return enriched;
  });
}

function isGitRepo(cwd) {
  return execQuick('git', ['rev-parse', '--is-inside-work-tree'], { cwd }) === 'true';
}

function captureGitState(cwd) {
  if (!isGitRepo(cwd)) return null;
  const statusRaw = execQuick('git', ['status', '--porcelain=v1', '-uall'], {
    cwd,
    preserveLeadingSpace: true,
  });
  const statusMap = new Map();
  if (statusRaw) {
    for (const line of statusRaw.split(/\r?\n/)) {
      if (line.length < 4) continue;
      let p = line.slice(3).trim();
      if (p.includes(' -> ')) p = p.split(' -> ').pop().trim();
      p = p.replace(/^"(.*)"$/, '$1');
      statusMap.set(p, line.slice(0, 2));
    }
  }
  return { statusMap };
}

function captureFsSnapshot(rootDir, maxEntries = 20_000, maxDepth = 8) {
  const snapshot = new Map();
  let count = 0;
  let truncated = false;

  function walk(dir, depth) {
    if (depth > maxDepth) return;
    if (count >= maxEntries) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (count >= maxEntries) {
        truncated = true;
        break;
      }
      if (entry.isDirectory()) {
        if (IGNORED_FS_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        const full = path.join(dir, entry.name);
        try {
          const rel = path.relative(rootDir, full).replace(/\\/g, '/');
          if (isTransientTempPath(rel)) continue;
          const st = fs.statSync(full);
          snapshot.set(rel, {
            sig: `${st.size}:${Math.trunc(st.mtimeMs)}`,
            birthtimeMs: Math.trunc(st.birthtimeMs || 0),
            mtimeMs: Math.trunc(st.mtimeMs || 0),
          });
          count++;
        } catch {}
      }
    }
  }

  walk(rootDir, 0);
  return { snapshot, truncated };
}

function diffFsSnapshots(before, after, cwd = null, jobStartedAt = 0) {
  const changes = [];
  if (!before || !after) return changes;
  const anyTruncated = Boolean(before.truncated || after.truncated);
  const startCutoff = jobStartedAt > 0 ? jobStartedAt - 2000 : 0;

  for (const [rel, afterMeta] of after.snapshot.entries()) {
    const beforeMeta = before.snapshot.get(rel);
    const afterSig = typeof afterMeta === 'string' ? afterMeta : afterMeta.sig;
    const beforeSig = beforeMeta ? (typeof beforeMeta === 'string' ? beforeMeta : beforeMeta.sig) : null;

    if (!beforeMeta) {
      // Guard against truncation shifts falsely labeling pre-existing files as newly created
      if (anyTruncated && startCutoff > 0 && typeof afterMeta === 'object') {
        const newestTs = Math.max(afterMeta.birthtimeMs || 0, afterMeta.mtimeMs || 0);
        if (newestTs > 0 && newestTs < startCutoff) {
          continue;
        }
      }
      changes.push({
        path: rel,
        kind: 'created',
        birthtimeMs: typeof afterMeta === 'object' ? afterMeta.birthtimeMs : 0,
        mtimeMs: typeof afterMeta === 'object' ? afterMeta.mtimeMs : 0,
      });
    } else if (beforeSig !== afterSig) {
      changes.push({
        path: rel,
        kind: 'modified',
        birthtimeMs: typeof afterMeta === 'object' ? afterMeta.birthtimeMs : 0,
        mtimeMs: typeof afterMeta === 'object' ? afterMeta.mtimeMs : 0,
      });
    }
  }

  for (const rel of before.snapshot.keys()) {
    if (!after.snapshot.has(rel)) {
      // Never falsely report a truncated/shifted file as deleted if it still exists on disk
      if (cwd) {
        try {
          if (fs.existsSync(path.join(cwd, rel))) {
            continue;
          }
        } catch {}
      }
      changes.push({ path: rel, kind: 'deleted' });
    }
  }
  return changes;
}

function diffGitStates(before, after, cwd) {
  if (!after) return { delta: [], diffStat: null };
  const delta = [];
  const beforeMap = before ? before.statusMap : new Map();
  for (const [filePath, code] of after.statusMap.entries()) {
    if (!beforeMap.has(filePath) || beforeMap.get(filePath) !== code) {
      delta.push(`${code} ${filePath}`);
    }
  }
  for (const [filePath] of beforeMap.entries()) {
    if (!after.statusMap.has(filePath)) {
      delta.push(`CLEARED ${filePath}`);
    }
  }
  const diffStat = execQuick('git', ['diff', '--stat'], { cwd });
  return { delta, diffStat: diffStat || null };
}

function findRolloutFile(threadId) {
  if (!threadId) return null;
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const sessionsRoot = path.join(codexHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return null;

  const now = new Date();
  const dateDirs = [];
  for (const offsetDays of [0, -1, 1]) {
    const d = new Date(now.getTime() + offsetDays * 86_400_000);
    const yyyy = String(d.getFullYear());
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    dateDirs.push(path.join(sessionsRoot, yyyy, mm, dd));
  }

  for (const dir of dateDirs) {
    try {
      const files = fs.readdirSync(dir);
      const hit = files.find((f) => f.includes(threadId) && f.endsWith('.jsonl'));
      if (hit) return path.join(dir, hit);
    } catch {}
  }

  function walk(dir, depth) {
    if (depth > 3) return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.includes(threadId) && e.name.endsWith('.jsonl')) {
        return full;
      }
      if (e.isDirectory() && depth < 3) {
        const found = walk(full, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  return walk(sessionsRoot, 0);
}

function normalizeRateLimits(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.primary && !raw.secondary && !raw.plan_type) return null;
  const fmtWin = (w) =>
    w && typeof w === 'object'
      ? {
          used_percent: Number(w.used_percent ?? 0),
          window_minutes: Number(w.window_minutes ?? 0),
          resets_at: w.resets_at ? new Date(Number(w.resets_at) * 1000).toISOString() : null,
        }
      : null;
  return {
    plan_type: raw.plan_type || null,
    primary_5h: fmtWin(raw.primary),
    secondary_7d: fmtWin(raw.secondary),
    rate_limit_reached: raw.rate_limit_reached_type || null,
  };
}

function readLatestQuotaStatus() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const sessionsRoot = path.join(codexHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return null;
  const now = new Date();
  const candidates = [];
  for (const offsetDays of [0, -1]) {
    const d = new Date(now.getTime() + offsetDays * 86_400_000);
    const dir = path.join(
      sessionsRoot,
      String(d.getFullYear()),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0')
    );
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const full = path.join(dir, f);
        try {
          const st = fs.statSync(full);
          candidates.push({ full, mtimeMs: st.mtimeMs });
        } catch {}
      }
    } catch {}
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const c of candidates.slice(0, 4)) {
    try {
      const raw = fs.readFileSync(c.full, 'utf8');
      const lines = raw.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"rate_limits"')) continue;
        try {
          const obj = JSON.parse(lines[i]);
          const q = normalizeRateLimits(obj.payload?.rate_limits);
          if (q) return q;
        } catch {}
      }
    } catch {}
  }
  return null;
}

function extractRolloutMetricsFromText(raw, fallbackContextWindow = DEFAULT_CONTEXT_WINDOW, rolloutPath = null) {
  const lines = String(raw || '').split(/\r?\n/);

  let lastTurnStartIdx = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].includes('"task_started"')) {
      lastTurnStartIdx = i;
      break;
    }
  }

  let lastCall = null;
  let threadTotal = null;
  let reportedContextWindow = null;
  let latestQuota = null;
  let turnApiCalls = 0;
  let turnInput = 0;
  let turnCached = 0;
  let turnOutput = 0;
  let turnReasoning = 0;
  let prevSeenTotalKey = null;
  const turnViewedImages = [];
  const turnWebSearches = [];
  const turnImagesGenerated = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    if (i >= lastTurnStartIdx) {
      // Legacy 0.177 direct view_image function call
      if (line.includes('"view_image"')) {
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'response_item' && obj.payload?.name === 'view_image' && obj.payload?.arguments) {
            const parsedArgs = JSON.parse(obj.payload.arguments);
            const normImg = normalizeViewedImagePath(parsedArgs?.path);
            if (normImg && !turnViewedImages.includes(normImg)) {
              turnViewedImages.push(normImg);
            }
          }
        } catch {}
      }
      // 0.178-0.180+ item_completed events (works inside code_mode_host / V8 exec as well as direct calls)
      if (
        line.includes('"item_completed"') &&
        (line.includes('"ImageView"') || line.includes('"WebSearch"') || line.includes('"ImageGeneration"'))
      ) {
        try {
          const obj = JSON.parse(line);
          const item = obj.type === 'event_msg' && obj.payload?.type === 'item_completed' ? obj.payload.item : null;
          if (item?.type === 'ImageView' && item.path) {
            const normImg = normalizeViewedImagePath(item.path);
            if (normImg && !turnViewedImages.includes(normImg)) {
              turnViewedImages.push(normImg);
            }
          } else if (item?.type === 'WebSearch' && item.query) {
            turnWebSearches.push({
              query: truncateText(item.query || '', 180),
              action: item.action?.type || 'search',
            });
          } else if (item?.type === 'ImageGeneration') {
            turnImagesGenerated.push({
              saved_path: normalizeViewedImagePath(item.saved_path || item.savedPath) || null,
              status: item.status || 'completed',
              revised_prompt:
                item.revised_prompt || item.revisedPrompt
                  ? truncateText(item.revised_prompt || item.revisedPrompt, 200)
                  : null,
            });
          }
        } catch {}
      }
    }

    if (!line.includes('"token_count"')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj.type !== 'event_msg' || obj.payload?.type !== 'token_count') continue;
    const q = normalizeRateLimits(obj.payload?.rate_limits);
    if (q) latestQuota = q;

    const info = obj.payload?.info;
    if (!info) continue;

    if (typeof info.model_context_window === 'number' && info.model_context_window > 0) {
      reportedContextWindow = info.model_context_window;
    }

    const lu = info.last_token_usage;
    const tu = info.total_token_usage;
    if (tu) threadTotal = tu;
    if (!lu) continue;

    const dedupKey = tu
      ? `${tu.input_tokens}:${tu.cached_input_tokens}:${tu.output_tokens}:${tu.reasoning_output_tokens}`
      : null;
    if (dedupKey && dedupKey === prevSeenTotalKey) continue;
    prevSeenTotalKey = dedupKey;

    lastCall = lu;
    if (i >= lastTurnStartIdx) {
      turnApiCalls++;
      turnInput += Number(lu.input_tokens || 0);
      turnCached += Number(lu.cached_input_tokens || 0);
      turnOutput += Number(lu.output_tokens || 0);
      turnReasoning += Number(lu.reasoning_output_tokens || 0);
    }
  }

  if (!lastCall && turnViewedImages.length === 0 && turnWebSearches.length === 0 && turnImagesGenerated.length === 0) {
    return null;
  }

  const effectiveWindow = reportedContextWindow || fallbackContextWindow;
  const lastIn = Number(lastCall?.input_tokens || 0);
  const lastCached = Number(lastCall?.cached_input_tokens || 0);
  return {
    rollout_path: rolloutPath,
    turn_api_calls: turnApiCalls,
    turn_input_tokens: turnInput,
    turn_cached_tokens: turnCached,
    turn_cache_hit_pct: turnInput > 0 ? round1((100 * turnCached) / turnInput) : 0,
    turn_output_tokens: turnOutput,
    turn_reasoning_tokens: turnReasoning,
    last_context_tokens: lastCall ? lastIn : null,
    last_call_cached_tokens: lastCall ? lastCached : null,
    last_call_cache_hit_pct: lastCall && lastIn > 0 ? round1((100 * lastCached) / lastIn) : null,
    context_window: effectiveWindow,
    context_used_pct: lastCall && effectiveWindow > 0 ? round1((100 * lastIn) / effectiveWindow) : null,
    thread_total_input_tokens: Number(threadTotal?.input_tokens || 0),
    thread_total_cached_tokens: Number(threadTotal?.cached_input_tokens || 0),
    turn_viewed_images: turnViewedImages,
    turn_web_searches: turnWebSearches,
    turn_images_generated: turnImagesGenerated,
    quota_status: latestQuota,
  };
}

function readRolloutCacheStats(threadId, fallbackContextWindow = DEFAULT_CONTEXT_WINDOW) {
  const rolloutPath = findRolloutFile(threadId);
  if (!rolloutPath) return null;

  try {
    const raw = fs.readFileSync(rolloutPath, 'utf8');
    return extractRolloutMetricsFromText(raw, fallbackContextWindow, rolloutPath);
  } catch {
    return null;
  }
}

export class CodexRunner {
  constructor({ pluginRoot, dataDir }) {
    this.pluginRoot = pluginRoot;
    this.dataDir = dataDir;
    this.jobsDir = path.join(dataDir, 'jobs');
    this.lanesFile = path.join(dataDir, 'lanes.json');
    this.enrichedCatalogFile = path.join(dataDir, 'enriched-model-catalog.json');
    fs.mkdirSync(this.jobsDir, { recursive: true });

    this.workerInstructionsPath = path.join(pluginRoot, 'prompts', 'codex-worker.md');
    this.outputSchemaPath = path.join(pluginRoot, 'prompts', 'worker-output-schema.json');

    this.jobs = new Map();
    this.lanes = new Map();
    this.activeLanes = new Map();
    this.activeThreads = new Map();
    this.cachedBinary = null;
    this.cachedBinaryAt = 0;
    this.cachedVersionStr = null;
    this.cachedCliVersion = null;
    this._catalogSourceSig = null;
    this._enrichedCatalogPath = null;
    this._completedSincePrune = 0;

    this._loadLanes();
    this._loadPersistedJobs();
    this._pruneStoredJobs();
  }

  _detectAuthConfig() {
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const cfgPath = path.join(codexHome, 'config.toml');
    let modelProvider = null;
    let explicitCatalogPath = null;
    try {
      const cfg = fs.readFileSync(cfgPath, 'utf8');
      // Only inspect top-level keys (before first [section])
      const topSection = cfg.split(/^\s*\[/m)[0] || '';
      const pm = topSection.match(/^\s*model_provider\s*=\s*['"]([^'"]+)['"]/m);
      if (pm && pm[1]) modelProvider = pm[1].trim();
      const cm = topSection.match(/^\s*model_catalog_json\s*=\s*['"]([^'"]+)['"]/m);
      if (cm && cm[1]) explicitCatalogPath = cm[1].trim();
    } catch {}

    const isCustomProvider =
      Boolean(modelProvider && modelProvider.toLowerCase() !== 'openai') ||
      Boolean(explicitCatalogPath);
    return {
      authMode: isCustomProvider ? 'custom_provider' : 'official',
      modelProvider: modelProvider || 'openai',
      explicitCatalogPath,
      codexHome,
    };
  }

  _discoverUserCatalogPath() {
    const { explicitCatalogPath, codexHome } = this._detectAuthConfig();
    const candidates = [];
    if (explicitCatalogPath) candidates.push(explicitCatalogPath);
    candidates.push(
      path.join(codexHome, 'models_cache.json'),
      path.join(codexHome, 'cc-switch-model-catalog.json')
    );

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        const parsed = safeReadJson(candidate);
        if (parsed && Array.isArray(parsed.models)) {
          return candidate;
        }
      }
    }
    return null;
  }

  _ensureEnrichedCatalog(enrichMode = 'auto') {
    if (enrichMode === false || enrichMode === 'false' || enrichMode === 'off') {
      return null;
    }
    const authCfg = this._detectAuthConfig();
    // On official OpenAI accounts (no custom model_provider / model_catalog_json), let Codex CLI
    // use OpenAI's live server-synced models_cache.json natively so persistent mode, priority tier,
    // image_generation, and future updates are never masked by a static overlay.
    if (enrichMode === 'auto' && authCfg.authMode === 'official') {
      return null;
    }
    const srcPath = authCfg.explicitCatalogPath || this._discoverUserCatalogPath();
    if (!srcPath) return null;
    try {
      const st = fs.statSync(srcPath);
      const sig = `${srcPath}:${st.size}:${Math.trunc(st.mtimeMs)}`;
      if (this._catalogSourceSig === sig && this._enrichedCatalogPath && fs.existsSync(this._enrichedCatalogPath)) {
        return this._enrichedCatalogPath;
      }
      const parsed = safeReadJson(srcPath);
      if (!parsed || !Array.isArray(parsed.models)) return null;
      const enriched = { ...parsed, models: enrichCatalogModels(parsed.models) };
      writeJsonAtomic(this.enrichedCatalogFile, enriched);
      this._catalogSourceSig = sig;
      this._enrichedCatalogPath = this.enrichedCatalogFile;
      return this.enrichedCatalogFile;
    } catch {
      return null;
    }
  }

  _prepareMediaInputs({ images, imageDetail, audios, videos, videoMaxFrames, cwd }) {
    const resolvedImages = [];
    const resolvedAudios = [];
    const manifestNotes = [];
    let tempDir = null;

    const ensureTempDir = () => {
      if (!tempDir) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-media-'));
      }
      return tempDir;
    };

    const resolveInputPath = (p) => {
      const s = String(p || '').trim();
      if (!s) return null;
      const abs = path.isAbsolute(s) ? path.resolve(s) : path.resolve(cwd, s);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`Attached media file does not exist: ${abs}`);
      }
      return abs;
    };

    for (const img of images || []) {
      const abs = resolveInputPath(img);
      if (abs) {
        resolvedImages.push({ path: abs, detail: imageDetail });
      }
    }

    const needFfmpeg =
      (Array.isArray(videos) && videos.length > 0) ||
      (Array.isArray(audios) &&
        audios.some((a) => !NATIVE_AUDIO_EXTS.has(path.extname(String(a || '')).toLowerCase())));
    const ffmpegBin = needFfmpeg ? findExecutable('ffmpeg') : null;
    const ffprobeBin = Array.isArray(videos) && videos.length > 0 ? findExecutable('ffprobe') : null;

    let audioIdx = 0;
    for (const aud of audios || []) {
      const abs = resolveInputPath(aud);
      if (!abs) continue;
      const ext = path.extname(abs).toLowerCase();
      if (NATIVE_AUDIO_EXTS.has(ext)) {
        resolvedAudios.push({ path: abs, source: path.basename(abs) });
      } else if (TRANSCODABLE_AUDIO_EXTS.has(ext)) {
        if (!ffmpegBin) {
          throw new Error(
            `Audio file "${abs}" requires transcoding to WAV, but ffmpeg was not found in PATH. Convert to .wav/.mp3 or install ffmpeg.`
          );
        }
        const outWav = path.join(ensureTempDir(), `audio_${++audioIdx}.wav`);
        execFileSync(
          ffmpegBin,
          ['-y', '-loglevel', 'error', '-i', abs, '-vn', '-ar', '16000', '-ac', '1', outWav],
          { timeout: 60_000, windowsHide: true, stdio: 'ignore' }
        );
        resolvedAudios.push({ path: outWav, source: path.basename(abs) });
      } else {
        throw new Error(
          `Unsupported audio format "${ext}" for "${abs}". Supported: ${[...NATIVE_AUDIO_EXTS, ...TRANSCODABLE_AUDIO_EXTS].join(', ')}`
        );
      }
    }

    const maxFrames = Math.min(Math.max(Number(videoMaxFrames) || 8, 1), 16);
    let vidIdx = 0;
    for (const vid of videos || []) {
      const abs = resolveInputPath(vid);
      if (!abs) continue;
      const ext = path.extname(abs).toLowerCase();
      if (ext && !VIDEO_EXTS.has(ext)) {
        throw new Error(
          `Unsupported video format "${ext}" for "${abs}". Supported: ${[...VIDEO_EXTS].join(', ')}`
        );
      }
      if (!ffmpegBin) {
        throw new Error(
          `Video attachment "${abs}" requires ffmpeg in PATH to extract frames and audio track.`
        );
      }

      vidIdx++;
      const vDir = path.join(ensureTempDir(), `video_${vidIdx}`);
      fs.mkdirSync(vDir, { recursive: true });

      let durationSec = 0;
      let hasAudio = false;
      if (ffprobeBin) {
        const probeRaw = execQuick(ffprobeBin, [
          '-v', 'error',
          '-show_entries', 'format=duration:stream=codec_type',
          '-of', 'json',
          abs,
        ]);
        try {
          const p = JSON.parse(probeRaw || '{}');
          durationSec = Number(p.format?.duration || 0);
          hasAudio = Array.isArray(p.streams) && p.streams.some((s) => s.codec_type === 'audio');
        } catch {}
      }

      const fps = durationSec > 0 ? Math.min(2, Math.max(0.1, maxFrames / durationSec)) : 1;
      const framePattern = path.join(vDir, 'frame_%02d.png');
      execFileSync(
        ffmpegBin,
        [
          '-y', '-loglevel', 'error', '-i', abs,
          '-vf', `fps=${fps.toFixed(4)},scale='min(1280,iw)':-2`,
          '-frames:v', String(maxFrames),
          framePattern,
        ],
        { timeout: 120_000, windowsHide: true, stdio: 'ignore' }
      );

      const frameFiles = fs
        .readdirSync(vDir)
        .filter((f) => f.endsWith('.png'))
        .sort()
        .map((f) => path.join(vDir, f));

      const frameDetail = imageDetail === 'auto' ? 'high' : imageDetail;
      const timestamps = [];
      for (let i = 0; i < frameFiles.length; i++) {
        resolvedImages.push({ path: frameFiles[i], detail: frameDetail });
        const ts =
          durationSec > 0 && frameFiles.length > 1
            ? round1((i * durationSec) / Math.max(1, frameFiles.length - 1))
            : round1(i / fps);
        timestamps.push(`#${i + 1}@${ts}s`);
      }

      let audioExtracted = false;
      if (hasAudio || !ffprobeBin) {
        const outAudio = path.join(vDir, 'audio_track.wav');
        try {
          execFileSync(
            ffmpegBin,
            ['-y', '-loglevel', 'error', '-i', abs, '-vn', '-ar', '16000', '-ac', '1', outAudio],
            { timeout: 60_000, windowsHide: true, stdio: 'ignore' }
          );
          if (fs.existsSync(outAudio) && fs.statSync(outAudio).size > 44) {
            resolvedAudios.push({ path: outAudio, source: `${path.basename(abs)} audio track` });
            audioExtracted = true;
          }
        } catch {}
      }

      manifestNotes.push(
        `Video "${path.basename(abs)}"${durationSec > 0 ? ` (${round1(durationSec)}s)` : ''}: ${frameFiles.length} keyframes attached (${timestamps.join(', ')})${audioExtracted ? ' + synchronized audio track attached' : ' (no audio track)'}.`
      );
    }

    const useAppServer =
      resolvedAudios.length > 0 ||
      (videos && videos.length > 0) ||
      (resolvedImages.length > 0 && imageDetail !== 'auto');

    return {
      resolvedImages,
      resolvedAudios,
      manifestNotes,
      useAppServer,
      tempDir,
      cleanup: () => {
        if (!tempDir) return;
        const dirToClean = tempDir;
        tempDir = null;
        setTimeout(() => {
          try {
            fs.rmSync(dirToClean, { recursive: true, force: true });
          } catch {}
        }, 400).unref();
      },
    };
  }

  _pruneLanesAuto() {
    const cutoff = Date.now() - DEFAULT_LANE_RETENTION_HOURS * 3_600_000;
    let changed = false;
    for (const [key, rec] of [...this.lanes.entries()]) {
      if (this.activeLanes.has(key)) continue;
      if ((rec.last_used_at || 0) < cutoff) {
        this.lanes.delete(key);
        changed = true;
      }
    }
    if (this.lanes.size > DEFAULT_MAX_STORED_LANES) {
      const sorted = [...this.lanes.entries()]
        .filter(([k]) => !this.activeLanes.has(k))
        .sort((a, b) => (a[1].last_used_at || 0) - (b[1].last_used_at || 0));
      let excess = this.lanes.size - DEFAULT_MAX_STORED_LANES;
      for (const [k] of sorted) {
        if (excess <= 0) break;
        this.lanes.delete(k);
        excess--;
        changed = true;
      }
    }
    return changed;
  }

  _pruneStoredJobs() {
    try {
      const metas = fs
        .readdirSync(this.jobsDir)
        .filter((f) => f.endsWith('.meta.json'))
        .map((f) => {
          const full = path.join(this.jobsDir, f);
          try {
            const st = fs.statSync(full);
            return { id: f.slice(0, -'.meta.json'.length), mtimeMs: st.mtimeMs };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);

      if (metas.length <= DEFAULT_MAX_STORED_JOBS) return 0;
      const toRemove = metas.length - DEFAULT_MAX_STORED_JOBS;
      let removed = 0;
      for (let i = 0; i < metas.length && removed < toRemove; i++) {
        const { id } = metas[i];
        const live = this.jobs.get(id);
        if (live && !live.done) continue;
        for (const ext of ['.meta.json', '.jsonl', '.last.txt']) {
          try {
            fs.rmSync(path.join(this.jobsDir, `${id}${ext}`), { force: true });
          } catch {}
        }
        this.jobs.delete(id);
        removed++;
      }
      return removed;
    } catch {
      return 0;
    }
  }

  _loadLanes() {
    const saved = safeReadJson(this.lanesFile);
    if (saved && typeof saved === 'object') {
      for (const [key, val] of Object.entries(saved)) {
        if (val && typeof val === 'object' && val.thread_id) {
          this.lanes.set(key, val);
        }
      }
    }
    if (this._pruneLanesAuto()) {
      this._saveLanes();
    }
  }

  _saveLanes() {
    this._pruneLanesAuto();
    const obj = {};
    for (const [k, v] of this.lanes.entries()) {
      obj[k] = v;
    }
    writeJsonAtomic(this.lanesFile, obj);
  }

  _loadPersistedJobs() {
    try {
      const files = fs.readdirSync(this.jobsDir).filter((f) => f.endsWith('.meta.json'));
      for (const file of files) {
        const meta = safeReadJson(path.join(this.jobsDir, file));
        if (meta && meta.job_id) {
          if (meta.status === 'running') {
            meta.status = 'interrupted';
          }
          this.jobs.set(meta.job_id, {
            id: meta.job_id,
            persistedReport: meta,
            done: true,
          });
        }
      }
    } catch {}
  }

  _computeLaneKey({
    cwd,
    lane,
    model,
    reasoningEffort,
    sandbox,
    useSilentWorkerPrompt,
    enforceStructuredOutput,
    leanMode,
    serviceTier,
    webSearch,
    longContext,
    enableImageGeneration,
    enableSubagents,
    enrichModelCatalog,
    modelVerbosity,
  }) {
    const payload = {
      cwdKey: normalizeCwdKey(cwd),
      lane: String(lane || 'default').trim() || 'default',
      model,
      reasoningEffort,
      sandbox,
      promptHash: useSilentWorkerPrompt ? fileHashShort(this.workerInstructionsPath) : 'user',
      schemaHash: enforceStructuredOutput ? fileHashShort(this.outputSchemaPath) : 'none',
      leanMode: Boolean(leanMode),
      serviceTier: serviceTier || 'default',
      webSearch: webSearch || DEFAULT_WEB_SEARCH,
      longContext: Boolean(longContext),
      enableImageGeneration: Boolean(enableImageGeneration),
      enableSubagents: Boolean(enableSubagents),
      enrichModelCatalog: String(enrichModelCatalog ?? 'auto'),
      modelVerbosity: modelVerbosity || DEFAULT_VERBOSITY,
    };
    return sha256Short(JSON.stringify(payload));
  }

  resolveEffort(params) {
    if (params.reasoning_effort) {
      const e = String(params.reasoning_effort).trim().toLowerCase();
      if (!VALID_EFFORTS.has(e)) {
        throw new Error(
          `Invalid reasoning_effort "${e}". Allowed: ${[...VALID_EFFORTS].join(', ')}`
        );
      }
      return e;
    }
    if (params.profile) {
      const p = String(params.profile).trim().toLowerCase();
      if (!PROFILE_TO_EFFORT[p]) {
        throw new Error(
          `Invalid profile "${p}". Allowed: ${Object.keys(PROFILE_TO_EFFORT).join(', ')}`
        );
      }
      return PROFILE_TO_EFFORT[p];
    }
    return VALID_EFFORTS.has(DEFAULT_REASONING_EFFORT) ? DEFAULT_REASONING_EFFORT : 'medium';
  }

  resolveCodexBinary(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && this.cachedBinary && now - this.cachedBinaryAt < 60_000) {
      if (fs.existsSync(this.cachedBinary)) {
        return this.cachedBinary;
      }
    }

    const candidates = [];
    if (process.env.CODEX_BIN) {
      candidates.push(process.env.CODEX_BIN);
    }

    const pathLookup =
      process.platform === 'win32'
        ? execQuick('where.exe', ['codex'])
        : execQuick('which', ['codex']);
    if (pathLookup) {
      for (const line of pathLookup.split(/\r?\n/)) {
        if (line.trim()) candidates.push(line.trim());
      }
    }

    if (process.platform === 'win32') {
      const psCmd =
        '(Get-AppxPackage -Name "OpenAI.Codex" | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation';
      const installLoc =
        execQuick('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd]) ||
        execQuick('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd]);
      if (installLoc) {
        candidates.push(path.join(installLoc, 'app', 'resources', 'codex.exe'));
        candidates.push(path.join(installLoc, 'codex.exe'));
      }

      const cfgPath = path.join(os.homedir(), '.codex', 'config.toml');
      try {
        const cfg = fs.readFileSync(cfgPath, 'utf8');
        const m = cfg.match(/CODEX_CLI_PATH\s*=\s*['"]([^'"]+)['"]/);
        if (m && m[1]) candidates.push(m[1]);
      } catch {}

      if (process.env.APPDATA) {
        candidates.push(path.join(process.env.APPDATA, 'npm', 'codex.cmd'));
      }
      candidates.push(path.join(os.homedir(), '.cargo', 'bin', 'codex.exe'));
    }

    for (const candidate of candidates) {
      try {
        if (candidate && fs.existsSync(candidate)) {
          if (this.cachedBinary !== candidate) {
            this.cachedVersionStr = null;
            this.cachedCliVersion = null;
          }
          this.cachedBinary = candidate;
          this.cachedBinaryAt = now;
          return candidate;
        }
      } catch {}
    }

    throw new Error(
      'Unable to locate codex binary. Checked CODEX_BIN, PATH, WindowsApps OpenAI.Codex package, and ~/.codex/config.toml.'
    );
  }

  getCliVersion(forceRefresh = false) {
    const binary = this.resolveCodexBinary(forceRefresh);
    if (!forceRefresh && this.cachedVersionStr && this.cachedCliVersion) {
      return {
        binary,
        versionStr: this.cachedVersionStr,
        semver: this.cachedCliVersion,
        supportsNativeFlags: isCliAtLeast(this.cachedCliVersion, 0, 180, 0),
      };
    }
    const versionStr = execQuick(binary, ['--version']);
    const semver = parseCliVersion(versionStr);
    this.cachedVersionStr = versionStr;
    this.cachedCliVersion = semver;
    return {
      binary,
      versionStr,
      semver,
      supportsNativeFlags: isCliAtLeast(semver, 0, 180, 0),
    };
  }

  findLaneRecord(cwd, laneName) {
    const normCwd = normalizeCwdKey(cwd);
    const targetLane = String(laneName || 'default').trim() || 'default';
    let best = null;
    for (const rec of this.lanes.values()) {
      if (normalizeCwdKey(rec.cwd) === normCwd && rec.lane === targetLane) {
        if (!best || (rec.last_used_at || 0) > (best.last_used_at || 0)) {
          best = rec;
        }
      }
    }
    return best;
  }

  checkHealth() {
    let binary = null;
    let version = null;
    let cliSemver = null;
    let supportsNativeFlags = false;
    let binaryError = null;
    try {
      const info = this.getCliVersion(true);
      binary = info.binary;
      version = info.versionStr;
      cliSemver = info.semver;
      supportsNativeFlags = info.supportsNativeFlags;
    } catch (err) {
      binaryError = err.message;
    }

    const authCfg = this._detectAuthConfig();
    const sourceCatalogPath = this._discoverUserCatalogPath();
    const enrichedCatalogPath = this._ensureEnrichedCatalog('auto');
    const catalog = safeReadJson(enrichedCatalogPath || sourceCatalogPath);
    const cacheClientVersion = catalog?.client_version || null;
    const cacheFetchedAt = catalog?.fetched_at || null;
    const cacheSemver = parseCliVersion(cacheClientVersion);
    let cacheStaleWarning = null;
    if (
      authCfg.authMode === 'official' &&
      cliSemver &&
      cacheSemver &&
      !isCliAtLeast(cacheSemver, cliSemver.major, cliSemver.minor, cliSemver.patch)
    ) {
      cacheStaleWarning = `models_cache.json was written by older client ${cacheClientVersion} (active CLI is ${version}); next Codex turn will auto-refresh official model capabilities.`;
    }

    let defaultModelEntry = null;
    if (catalog && Array.isArray(catalog.models)) {
      const found = catalog.models.find((m) => m.slug === DEFAULT_MODEL);
      if (found) {
        defaultModelEntry = {
          slug: found.slug,
          context_window: found.context_window,
          max_context_window: found.max_context_window || found.context_window,
          auto_compact_token_limit: found.auto_compact_token_limit,
          shell_type: found.shell_type,
          apply_patch_tool_type: found.apply_patch_tool_type || null,
          supports_parallel_tool_calls: Boolean(found.supports_parallel_tool_calls),
          supports_image_detail_original: Boolean(found.supports_image_detail_original),
          service_tiers: (found.service_tiers || []).map((t) => t.id || t),
          input_modalities: found.input_modalities || ['text', 'image'],
          supported_reasoning_levels: (found.supported_reasoning_levels || []).map((r) => r.effort),
        };
      }
    }

    const ffmpegBin = findExecutable('ffmpeg');
    const ffprobeBin = findExecutable('ffprobe');
    const latestQuota = authCfg.authMode === 'official' ? readLatestQuotaStatus() : null;
    const supportsPersistent = Boolean(
      defaultModelEntry?.supported_reasoning_levels?.includes('persistent')
    );
    const supportsAudioModality = Boolean(
      defaultModelEntry?.input_modalities?.includes('audio')
    );

    const allLanes = this.listLanes();
    const warmLanes = allLanes.filter((l) => l.busy || l.idle_minutes <= DEFAULT_LANE_IDLE_MINUTES);
    const recentJobs = this.listJobs(8);
    return {
      ok: Boolean(binary && version),
      version: PLUGIN_VERSION,
      auth_mode: authCfg.authMode,
      model_provider: authCfg.modelProvider,
      codex_binary: binary,
      codex_version: version,
      cli_features: {
        native_cli_flags: supportsNativeFlags,
        no_subagents_flag: supportsNativeFlags,
        ignore_rules_flag: supportsNativeFlags,
      },
      binary_error: binaryError,
      quota_status: latestQuota,
      defaults: {
        model: DEFAULT_MODEL,
        profile: 'balanced',
        reasoning_effort: DEFAULT_REASONING_EFFORT,
        reasoning_summary: 'none',
        model_verbosity: DEFAULT_VERBOSITY,
        web_search: DEFAULT_WEB_SEARCH,
        long_context: false,
        sandbox: 'workspace-write',
        approval_policy: 'never',
        session_mode: 'auto',
        lean_mode: true,
        enrich_model_catalog: 'auto',
        strict_guard: true,
        allow_destructive: false,
        auto_revert_violations: true,
        max_commands: DEFAULT_MAX_COMMANDS,
        persistent_default_max_commands: PERSISTENT_DEFAULT_MAX_COMMANDS,
        persistent_default_timeout_sec: PERSISTENT_DEFAULT_TIMEOUT_SEC,
        max_identical_fail_retries: DEFAULT_MAX_IDENTICAL_FAILS,
        max_consecutive_reconnects: DEFAULT_MAX_CONSECUTIVE_RECONNECTS,
        auto_rotate_tokens: DEFAULT_AUTO_ROTATE_TOKENS,
        lane_idle_minutes: DEFAULT_LANE_IDLE_MINUTES,
        lane_retention_hours: DEFAULT_LANE_RETENTION_HOURS,
        max_stored_jobs: DEFAULT_MAX_STORED_JOBS,
      },
      capabilities: {
        persistent_mode: supportsPersistent || (authCfg.authMode === 'official' && Boolean(cacheStaleWarning)),
        fast_service_tier: authCfg.authMode === 'official',
        native_image_generation: authCfg.authMode === 'official',
        native_images: true,
        image_detail_original: true,
        view_image_self_check: true,
        native_audio: supportsAudioModality || (authCfg.authMode === 'official' && Boolean(cacheStaleWarning)),
        audio_transcoding: Boolean(ffmpegBin),
        video_ingestion: Boolean(ffmpegBin),
        ffmpeg_path: ffmpegBin,
        ffprobe_path: ffprobeBin,
        thread_fork: true,
        async_batch: true,
        live_progress_telemetry: true,
        web_search: true,
        long_context: true,
      },
      catalog_check: {
        source_catalog_path: sourceCatalogPath,
        enriched_catalog_active: Boolean(enrichedCatalogPath),
        native_official_catalog: authCfg.authMode === 'official' && !enrichedCatalogPath,
        cache_client_version: cacheClientVersion,
        cache_fetched_at: cacheFetchedAt,
        ...(cacheStaleWarning ? { cache_stale_warning: cacheStaleWarning } : {}),
        default_model_available: Boolean(defaultModelEntry),
        model_info: defaultModelEntry,
      },
      prompt_assets: {
        worker_instructions_exists: fs.existsSync(this.workerInstructionsPath),
        worker_instructions_hash: fileHashShort(this.workerInstructionsPath),
        output_schema_exists: fs.existsSync(this.outputSchemaPath),
        output_schema_hash: fileHashShort(this.outputSchemaPath),
      },
      data_dir: this.dataDir,
      cached_lanes_total: allLanes.length,
      warm_lanes_count: warmLanes.length,
      cached_lanes: allLanes.slice(0, 8),
      active_jobs: [...this.jobs.values()].filter((j) => !j.done).length,
      recent_jobs: recentJobs,
    };
  }

  listLanes(cwdFilter = null) {
    const normFilter = cwdFilter ? normalizeCwdKey(cwdFilter) : null;
    const now = Date.now();
    const out = [];
    for (const lane of this.lanes.values()) {
      if (normFilter && normalizeCwdKey(lane.cwd) !== normFilter) continue;
      const ctxWin = lane.context_window || (lane.long_context ? LONG_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW);
      out.push({
        lane_key: lane.lane_key,
        lane: lane.lane,
        cwd: lane.cwd,
        model: lane.model,
        reasoning_effort: lane.reasoning_effort,
        sandbox: lane.sandbox,
        web_search: lane.web_search || DEFAULT_WEB_SEARCH,
        long_context: Boolean(lane.long_context),
        thread_id: lane.thread_id,
        turns: lane.turns || 0,
        last_context_tokens: lane.last_context_tokens || 0,
        context_used_pct: round1((100 * (lane.last_context_tokens || 0)) / ctxWin),
        last_call_cache_hit_pct: lane.last_call_cache_hit_pct ?? null,
        idle_minutes: round1((now - (lane.last_used_at || now)) / 60_000),
        busy: this.activeLanes.has(lane.lane_key),
        last_status: lane.last_status || null,
      });
    }
    return out.sort((a, b) => a.idle_minutes - b.idle_minutes);
  }

  manageCache({
    action = 'status',
    cwd = null,
    lane = null,
    max_idle_minutes = null,
    limit = 15,
    include_expired = false,
  }) {
    if (action === 'status') {
      const all = this.listLanes(cwd);
      const warm = all.filter((l) => l.busy || l.idle_minutes <= DEFAULT_LANE_IDLE_MINUTES);
      const expiredCount = all.length - warm.length;
      const cap = Math.min(Math.max(Number(limit) || 15, 1), 50);
      const shown = (include_expired ? all : warm).slice(0, cap);
      return {
        action: 'status',
        auto_rotate_tokens: DEFAULT_AUTO_ROTATE_TOKENS,
        lane_idle_minutes: DEFAULT_LANE_IDLE_MINUTES,
        total_lanes: all.length,
        warm_lanes: warm.length,
        expired_lanes: expiredCount,
        lanes: shown,
      };
    }

    if (action === 'reset') {
      const normCwd = cwd ? normalizeCwdKey(cwd) : null;
      let removed = 0;
      const skippedBusy = [];
      for (const [key, rec] of [...this.lanes.entries()]) {
        if (normCwd && normalizeCwdKey(rec.cwd) !== normCwd) continue;
        if (lane && rec.lane !== lane) continue;
        if (this.activeLanes.has(key)) {
          skippedBusy.push({ lane_key: key, lane: rec.lane, cwd: rec.cwd });
          continue;
        }
        this.lanes.delete(key);
        removed++;
      }
      this._saveLanes();
      return { action: 'reset', removed, skipped_busy: skippedBusy, remaining: this.lanes.size };
    }

    if (action === 'prune') {
      const idleMin = Number(max_idle_minutes) || DEFAULT_LANE_IDLE_MINUTES;
      const cutoff = Date.now() - idleMin * 60_000;
      let removed = 0;
      for (const [key, rec] of [...this.lanes.entries()]) {
        if (this.activeLanes.has(key)) continue;
        if ((rec.last_used_at || 0) < cutoff || (rec.consecutive_failures || 0) >= 2) {
          this.lanes.delete(key);
          removed++;
        }
      }
      this._saveLanes();
      return { action: 'prune', removed, remaining: this.lanes.size };
    }

    throw new Error(`Unknown cache action "${action}". Allowed: status, reset, prune.`);
  }

  _buildSharedConfigFlags({
    reasoningEffort,
    sandbox,
    useSilentWorkerPrompt,
    leanMode,
    serviceTier,
    webSearch,
    longContext,
    isOfficialAuth,
    enableImageGeneration,
    enableSubagents,
    enrichedCatalogPath,
    modelVerbosity,
    useNativeCliFlags = false,
    invokeMode = 'exec',
    cliSupports0180Features = false,
  }) {
    const flags = [];
    // Keep underlying thread settings identical across exec, resume, fork, and app-server.
    // On codex-cli >= 0.180, use dedicated CLI flags on exec/resume/fork (zero deprecation warnings + --no-subagents).
    if (useNativeCliFlags) {
      flags.push('--effort', reasoningEffort);
      flags.push('--reasoning-summary', 'none');
      if (modelVerbosity) {
        flags.push('--verbosity', modelVerbosity);
      }
      if (webSearch) {
        flags.push('--web-search', webSearch);
      }
      flags.push('--ignore-rules');
      if (invokeMode === 'exec') {
        flags.push('-s', sandbox);
        if (leanMode) {
          flags.push('--no-read-memories');
          flags.push(enableSubagents ? '--subagents' : '--no-subagents');
        } else if (enableSubagents) {
          flags.push('--subagents');
        }
      } else {
        flags.push('-c', `sandbox_mode="${sandbox}"`);
      }
      if (serviceTier && invokeMode !== 'resume') {
        flags.push('--service-tier', serviceTier);
      }
    } else {
      flags.push('-c', `model_reasoning_effort="${reasoningEffort}"`);
      flags.push('-c', 'model_reasoning_summary="none"');
      flags.push('-c', `sandbox_mode="${sandbox}"`);
      if (modelVerbosity) {
        flags.push('-c', `model_verbosity="${modelVerbosity}"`);
      }
      if (webSearch) {
        flags.push('-c', `web_search="${webSearch}"`);
      }
      if (serviceTier) {
        flags.push('-c', `service_tier="${serviceTier}"`);
      }
    }

    flags.push('-c', 'hide_agent_reasoning=true');
    flags.push('-c', 'suppress_unstable_features_warning=true');
    flags.push('-c', 'approval_policy="never"');
    flags.push('-c', 'notify=[]');

    if (longContext) {
      const ctxWin = isOfficialAuth ? OFFICIAL_LONG_CONTEXT_WINDOW : LONG_CONTEXT_WINDOW;
      const autoCompact = isOfficialAuth ? OFFICIAL_LONG_CONTEXT_AUTO_COMPACT : LONG_CONTEXT_AUTO_COMPACT;
      flags.push('-c', `model_context_window=${ctxWin}`);
      flags.push('-c', `model_auto_compact_token_limit=${autoCompact}`);
    }
    if (enrichedCatalogPath) {
      flags.push('-c', `model_catalog_json="${toTomlPath(enrichedCatalogPath)}"`);
    }

    if (leanMode) {
      const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
      for (const srvName of parseConfiguredMcpServers(path.join(codexHome, 'config.toml'))) {
        flags.push('-c', `mcp_servers.${srvName}.enabled=false`);
      }
      for (const feat of DISABLED_BLOAT_FEATURES) {
        flags.push('--disable', feat);
      }
      if (cliSupports0180Features) {
        for (const feat of DISABLED_BLOAT_FEATURES_0180) {
          flags.push('--disable', feat);
        }
      }
      if (!enableSubagents) {
        flags.push('--disable', 'multi_agent_v2');
      } else {
        flags.push('--enable', 'multi_agent_v2');
      }
      if (!enableImageGeneration) {
        flags.push('--disable', 'image_generation');
      } else {
        flags.push('--enable', 'image_generation');
      }
      for (const feat of ENABLED_LEAN_FEATURES) {
        flags.push('--enable', feat);
      }
    } else {
      if (enableImageGeneration) flags.push('--enable', 'image_generation');
      if (enableSubagents) flags.push('--enable', 'multi_agent_v2');
    }

    if (useSilentWorkerPrompt && fs.existsSync(this.workerInstructionsPath)) {
      flags.push('-c', `model_instructions_file="${toTomlPath(this.workerInstructionsPath)}"`);
    }
    return flags;
  }

  _buildExecArgs({
    invokeMode,
    threadId,
    cwd,
    model,
    reasoningEffort,
    sandbox,
    writableDirs,
    resolvedImages,
    lastMessagePath,
    useSilentWorkerPrompt,
    enforceStructuredOutput,
    leanMode,
    serviceTier,
    webSearch,
    longContext,
    isOfficialAuth,
    enableImageGeneration,
    enableSubagents,
    enrichedCatalogPath,
    modelVerbosity,
    useNativeCliFlags = false,
  }) {
    const args =
      invokeMode === 'resume'
        ? ['exec', 'resume']
        : invokeMode === 'fork'
          ? ['exec', 'fork']
          : ['exec'];

    args.push('-m', model);
    args.push(
      ...this._buildSharedConfigFlags({
        reasoningEffort,
        sandbox,
        useSilentWorkerPrompt,
        leanMode,
        serviceTier,
        webSearch,
        longContext,
        isOfficialAuth,
        enableImageGeneration,
        enableSubagents,
        enrichedCatalogPath,
        modelVerbosity,
        useNativeCliFlags,
        invokeMode,
        cliSupports0180Features: useNativeCliFlags,
      })
    );

    if (invokeMode === 'exec') {
      args.push('-C', cwd);
      for (const dir of writableDirs || []) {
        if (dir) args.push('--add-dir', path.resolve(dir));
      }
    }

    args.push('--skip-git-repo-check');
    args.push('--json');
    args.push('-o', lastMessagePath);

    if (enforceStructuredOutput && fs.existsSync(this.outputSchemaPath)) {
      args.push('--output-schema', this.outputSchemaPath);
    }

    for (const img of resolvedImages || []) {
      if (img?.path) args.push('-i', img.path);
    }

    if (invokeMode === 'resume' || invokeMode === 'fork') {
      args.push(threadId);
    }
    args.push('-');
    return args;
  }

  _buildAppServerArgs({
    reasoningEffort,
    sandbox,
    useSilentWorkerPrompt,
    leanMode,
    serviceTier,
    webSearch,
    longContext,
    isOfficialAuth,
    enableImageGeneration,
    enableSubagents,
    enrichedCatalogPath,
    modelVerbosity,
    cliSupports0180Features = false,
  }) {
    return [
      'app-server',
      '--stdio',
      ...this._buildSharedConfigFlags({
        reasoningEffort,
        sandbox,
        useSilentWorkerPrompt,
        leanMode,
        serviceTier,
        webSearch,
        longContext,
        isOfficialAuth,
        enableImageGeneration,
        enableSubagents,
        enrichedCatalogPath,
        modelVerbosity,
        useNativeCliFlags: false,
        invokeMode: 'app-server',
        cliSupports0180Features,
      }),
    ];
  }

  _wrapPrompt(
    task,
    { invokeMode, enforceStructuredOutput, allowedPaths, forbiddenPaths, mediaManifestNotes, reasoningEffort }
  ) {
    const tag = invokeMode === 'resume' ? '[NEXT]' : invokeMode === 'fork' ? '[FORK]' : '[WORK]';
    const lines = [tag];
    if (allowedPaths?.length) {
      lines.push(`ALLOWED_PATHS (WRITE WHITELIST — MODIFY NOTHING ELSE): ${allowedPaths.join(', ')}`);
    }
    if (forbiddenPaths?.length) {
      lines.push(
        `FORBIDDEN_PATHS (READ-ONLY — MAY READ AS INPUTS, NEVER MODIFY OR DELETE): ${forbiddenPaths.join(', ')}`
      );
    }
    if (reasoningEffort === 'persistent') {
      lines.push(
        'PERSISTENT_MODE_SCOPE_LOCK: Channel all extra verification, edge-case hardening, and iterative refinement STRICTLY inside ALLOWED_PATHS. Never expand scope, touch forbidden files, or write unrequested prose/docs.'
      );
    }
    if (mediaManifestNotes?.length) {
      lines.push('MEDIA_ATTACHMENTS:');
      for (const note of mediaManifestNotes) {
        lines.push(`- ${note}`);
      }
    }
    lines.push(validateTaskText(task));
    lines.push(
      enforceStructuredOutput
        ? 'Execute directly without commentary. Obey write boundaries strictly. Final output: schema JSON only.'
        : 'Execute directly without commentary. Obey write boundaries strictly. Output ONLY OK or ERR:<reason>.'
    );
    return lines.join('\n') + '\n';
  }

  async runBatch(params, onProgress) {
    const tasks = params?.tasks;
    if (!Array.isArray(tasks) || tasks.length === 0) {
      throw new Error('tasks must be a non-empty array.');
    }
    if (tasks.length > 6) {
      throw new Error('Batch size capped at 6 tasks per call to protect workspace stability.');
    }

    const defaultCwd = params.cwd ? path.resolve(params.cwd) : null;
    const maxConcurrency = Math.min(Math.max(Number(params.max_concurrency) || 3, 1), 4);
    const batchStartedAt = Date.now();

    const normalized = tasks.map((t, idx) => {
      const cwd = path.resolve(t.cwd || defaultCwd || process.cwd());
      const allowedPaths = Array.isArray(t.allowed_paths) ? t.allowed_paths.filter(Boolean) : [];
      const forbiddenPaths = Array.isArray(t.forbidden_paths)
        ? t.forbidden_paths.filter(Boolean)
        : [];
      return {
        id: String(t.id || `task_${idx + 1}`),
        lane: String(t.lane || `batch-${idx + 1}`),
        cwd,
        cwdKey: normalizeCwdKey(cwd),
        task: validateTaskText(t.task ?? t.instruction ?? t.prompt),
        allowed_paths: allowedPaths,
        forbidden_paths: forbiddenPaths,
        ignore_paths: Array.isArray(t.ignore_paths)
          ? t.ignore_paths.filter(Boolean)
          : Array.isArray(params.ignore_paths)
            ? params.ignore_paths.filter(Boolean)
            : [],
        profile: t.profile || params.profile,
        reasoning_effort: t.reasoning_effort || params.reasoning_effort,
        model: t.model || params.model,
        sandbox: t.sandbox || params.sandbox || 'workspace-write',
        timeout_sec: t.timeout_sec || params.timeout_sec,
        strict_guard: t.strict_guard ?? params.strict_guard ?? true,
        allow_destructive: t.allow_destructive ?? params.allow_destructive ?? false,
        auto_revert_violations: t.auto_revert_violations ?? params.auto_revert_violations,
        max_commands: t.max_commands || params.max_commands,
        max_files_changed: t.max_files_changed || params.max_files_changed,
        session_mode: t.session_mode || params.session_mode || 'auto',
        service_tier: t.service_tier || params.service_tier,
        web_search: t.web_search || params.web_search,
        long_context: t.long_context ?? params.long_context,
        enable_image_generation: t.enable_image_generation ?? params.enable_image_generation,
        enable_subagents: t.enable_subagents ?? params.enable_subagents,
        images: t.images,
        audios: t.audios,
        videos: t.videos,
        image_detail: t.image_detail || params.image_detail,
        video_max_frames: t.video_max_frames || params.video_max_frames,
      };
    });

    // Enforce disjoint lane names & disjoint allowed_paths for tasks sharing the same cwd
    for (let i = 0; i < normalized.length; i++) {
      for (let j = i + 1; j < normalized.length; j++) {
        const a = normalized[i];
        const b = normalized[j];
        if (a.cwdKey !== b.cwdKey) continue;
        if (a.lane === b.lane) {
          throw new Error(
            `Batch conflict: tasks "${a.id}" and "${b.id}" share cwd and lane "${a.lane}". Assign distinct lane names.`
          );
        }
        if (a.sandbox !== 'read-only' && b.sandbox !== 'read-only') {
          if (a.allowed_paths.length === 0 || b.allowed_paths.length === 0) {
            throw new Error(
              `Batch safety block: parallel write tasks "${a.id}" and "${b.id}" in the same cwd MUST each declare disjoint allowed_paths.`
            );
          }
          for (const pa of a.allowed_paths) {
            for (const pb of b.allowed_paths) {
              if (patternsOverlap(pa, pb, a.cwd)) {
                throw new Error(
                  `Batch scope overlap between "${a.id}" (${pa}) and "${b.id}" (${pb}). Parallel write lanes must have strictly disjoint allowed_paths.`
                );
              }
            }
          }
        }
      }
    }

    // Async batch mode: validate disjoint paths upfront, launch all jobs immediately, return job handles
    // Prevents MCP client RPC timeouts on long (>3m) parallel visual, debugging, or persistent batches.
    if (params.async) {
      const batchId = `bx_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const launched = [];
      for (let idx = 0; idx < normalized.length; idx++) {
        const item = normalized[idx];
        const siblingAllowedPaths = normalized
          .filter((other, oIdx) => oIdx !== idx && other.cwdKey === item.cwdKey)
          .flatMap((other) => other.allowed_paths);
        const handle = await this.runTask({
          mode: 'exec',
          cwd: item.cwd,
          task: item.task,
          lane: item.lane,
          model: item.model,
          profile: item.profile,
          reasoning_effort: item.reasoning_effort,
          sandbox: item.sandbox,
          timeout_sec: item.timeout_sec,
          strict_guard: item.strict_guard,
          allow_destructive: item.allow_destructive,
          allowed_paths: item.allowed_paths,
          forbidden_paths: item.forbidden_paths,
          ignore_paths: item.ignore_paths,
          sibling_allowed_paths: siblingAllowedPaths,
          auto_revert_violations: item.auto_revert_violations,
          max_commands: item.max_commands,
          max_files_changed: item.max_files_changed,
          session_mode: item.session_mode,
          service_tier: item.service_tier,
          web_search: item.web_search,
          long_context: item.long_context,
          enable_image_generation: item.enable_image_generation,
          enable_subagents: item.enable_subagents,
          images: item.images,
          audios: item.audios,
          videos: item.videos,
          image_detail: item.image_detail,
          video_max_frames: item.video_max_frames,
          async: true,
        });
        launched.push({ id: item.id, lane: item.lane, ...handle });
      }
      return {
        batch_id: batchId,
        status: 'running',
        total: launched.length,
        jobs: launched,
      };
    }

    const results = new Array(normalized.length);
    let cursor = 0;

    const workerLoop = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= normalized.length) break;
        const item = normalized[idx];
        const siblingAllowedPaths = normalized
          .filter((other, oIdx) => oIdx !== idx && other.cwdKey === item.cwdKey)
          .flatMap((other) => other.allowed_paths);
        try {
          const report = await this.runTask(
            {
              mode: 'exec',
              cwd: item.cwd,
              task: item.task,
              lane: item.lane,
              model: item.model,
              profile: item.profile,
              reasoning_effort: item.reasoning_effort,
              sandbox: item.sandbox,
              timeout_sec: item.timeout_sec,
              strict_guard: item.strict_guard,
              allow_destructive: item.allow_destructive,
              allowed_paths: item.allowed_paths,
              forbidden_paths: item.forbidden_paths,
              ignore_paths: item.ignore_paths,
              sibling_allowed_paths: siblingAllowedPaths,
              auto_revert_violations: item.auto_revert_violations,
              max_commands: item.max_commands,
              max_files_changed: item.max_files_changed,
              session_mode: item.session_mode,
              service_tier: item.service_tier,
              web_search: item.web_search,
              long_context: item.long_context,
              enable_image_generation: item.enable_image_generation,
              enable_subagents: item.enable_subagents,
              images: item.images,
              audios: item.audios,
              videos: item.videos,
              image_detail: item.image_detail,
              video_max_frames: item.video_max_frames,
              async: false,
            },
            onProgress
              ? (step, msg) => onProgress(step, `[${item.id}] ${msg}`)
              : undefined
          );
          results[idx] = { id: item.id, lane: item.lane, report };
        } catch (err) {
          results[idx] = {
            id: item.id,
            lane: item.lane,
            report: { status: 'failed', errors: [err?.message || String(err)] },
          };
        }
      }
    };

    const workers = [];
    const poolSize = Math.min(maxConcurrency, normalized.length);
    for (let i = 0; i < poolSize; i++) {
      workers.push(workerLoop());
    }
    await Promise.all(workers);

    let completed = 0;
    let failed = 0;
    let guardBlocked = 0;
    let budgetReached = 0;
    let allGuardsPassed = true;
    let totalFilesChanged = 0;

    for (const r of results) {
      const st = r.report?.status;
      if (st === 'completed') completed++;
      else if (st === 'guard_blocked') guardBlocked++;
      else if (st === 'budget_reached') budgetReached++;
      else failed++;
      if (r.report?.guard_audit && !r.report.guard_audit.passed) {
        allGuardsPassed = false;
      }
      totalFilesChanged += r.report?.observed_evidence?.files_changed?.length || 0;
    }

    return {
      status:
        failed === 0 && guardBlocked === 0 && budgetReached === 0 && allGuardsPassed
          ? 'completed'
          : 'failed',
      summary: {
        total: results.length,
        completed,
        failed,
        guard_blocked: guardBlocked,
        budget_reached: budgetReached,
        all_guards_passed: allGuardsPassed,
        total_files_changed: totalFilesChanged,
        total_duration_ms: Date.now() - batchStartedAt,
        max_concurrency: poolSize,
      },
      results,
    };
  }

  async runTask(params, onProgress) {
    const requestedMode =
      params.mode === 'resume' ? 'resume' : params.mode === 'fork' ? 'fork' : 'exec';
    const validatedTask = validateTaskText(params.task ?? params.instruction ?? params.prompt);
    const cwd = path.resolve(params.cwd || process.cwd());
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new Error(`Working directory does not exist or is not a directory: ${cwd}`);
    }

    const model = String(params.model || DEFAULT_MODEL).trim();
    const reasoningEffort = this.resolveEffort(params);
    const sandbox = String(params.sandbox || 'workspace-write').trim();
    if (!VALID_SANDBOXES.has(sandbox)) {
      throw new Error(
        `Invalid sandbox "${sandbox}". Allowed: ${[...VALID_SANDBOXES].join(', ')}`
      );
    }

    const webSearch = String(params.web_search || DEFAULT_WEB_SEARCH).trim().toLowerCase();
    if (!VALID_WEB_SEARCH.has(webSearch)) {
      throw new Error(
        `Invalid web_search "${webSearch}". Allowed: ${[...VALID_WEB_SEARCH].join(', ')}`
      );
    }

    const imageDetail = String(params.image_detail || 'auto').trim().toLowerCase();
    if (!VALID_IMAGE_DETAIL.has(imageDetail)) {
      throw new Error(
        `Invalid image_detail "${imageDetail}". Allowed: ${[...VALID_IMAGE_DETAIL].join(', ')}`
      );
    }

    const modelVerbosity = String(params.model_verbosity || DEFAULT_VERBOSITY).trim().toLowerCase();
    if (!VALID_VERBOSITY.has(modelVerbosity)) {
      throw new Error(
        `Invalid model_verbosity "${modelVerbosity}". Allowed: ${[...VALID_VERBOSITY].join(', ')}`
      );
    }

    const authCfg = this._detectAuthConfig();
    const isOfficialAuth = authCfg.authMode === 'official';
    const isPersistent = reasoningEffort === 'persistent';

    const longContext = Boolean(params.long_context);
    const enableImageGeneration = Boolean(params.enable_image_generation);
    const enableSubagents = Boolean(params.enable_subagents);
    const enrichModelCatalog =
      params.enrich_model_catalog === undefined || params.enrich_model_catalog === null
        ? 'auto'
        : params.enrich_model_catalog;
    const enrichedCatalogPath = this._ensureEnrichedCatalog(enrichModelCatalog);

    const defaultTimeout = isPersistent ? PERSISTENT_DEFAULT_TIMEOUT_SEC : 900;
    const timeoutSec = Math.min(Math.max(Number(params.timeout_sec) || defaultTimeout, 15), MAX_TIMEOUT_SEC);
    const useSilentWorkerPrompt = params.use_silent_worker_prompt !== false;
    const enforceStructuredOutput = params.enforce_structured_output !== false;
    const leanMode = params.lean_mode !== false;
    const strictGuard = params.strict_guard !== false;
    const allowDestructive = Boolean(params.allow_destructive);
    const allowedPaths = Array.isArray(params.allowed_paths)
      ? params.allowed_paths.map((p) => normalizeRelPath(p, cwd)).filter(Boolean)
      : [];
    const forbiddenPaths = Array.isArray(params.forbidden_paths)
      ? params.forbidden_paths.map((p) => normalizeRelPath(p, cwd)).filter(Boolean)
      : [];
    const ignorePaths = Array.isArray(params.ignore_paths)
      ? params.ignore_paths.map((p) => normalizeRelPath(p, cwd)).filter(Boolean)
      : [];
    const siblingAllowedPaths = Array.isArray(params.sibling_allowed_paths)
      ? params.sibling_allowed_paths.map((p) => normalizeRelPath(p, cwd)).filter(Boolean)
      : [];
    const hasScopeRules = allowedPaths.length > 0 || forbiddenPaths.length > 0;
    const autoRevertViolations =
      params.auto_revert_violations !== undefined
        ? Boolean(params.auto_revert_violations)
        : hasScopeRules;
    const killOnScopeViolation =
      params.kill_on_scope_violation !== undefined
        ? Boolean(params.kill_on_scope_violation)
        : strictGuard && hasScopeRules;
    const defaultCmdBudget = isPersistent ? PERSISTENT_DEFAULT_MAX_COMMANDS : DEFAULT_MAX_COMMANDS;
    const maxCommands = Math.min(
      MAX_COMMANDS_LIMIT,
      Math.max(1, Number(params.max_commands) || defaultCmdBudget)
    );
    const maxFilesChanged =
      params.max_files_changed !== undefined && params.max_files_changed !== null
        ? Math.max(1, Number(params.max_files_changed))
        : null;
    let serviceTier = params.service_tier ? String(params.service_tier).trim().toLowerCase() : null;
    if (serviceTier === 'default' || serviceTier === 'standard') {
      serviceTier = null;
    } else if (serviceTier === 'fast' && isOfficialAuth) {
      serviceTier = 'priority';
    }

    const isAsync = Boolean(params.async);
    const laneName = String(params.target_lane || params.lane || 'default').trim() || 'default';
    const sessionMode = params.fresh_session
      ? 'fresh'
      : String(params.session_mode || 'auto').trim().toLowerCase();
    const defaultRotateForMode = longContext
      ? isOfficialAuth
        ? OFFICIAL_LONG_CONTEXT_AUTO_ROTATE
        : LONG_CONTEXT_AUTO_ROTATE
      : DEFAULT_AUTO_ROTATE_TOKENS;
    const autoRotateTokens = Math.max(
      32_000,
      Number(params.auto_rotate_tokens) || defaultRotateForMode
    );

    const laneKey = this._computeLaneKey({
      cwd,
      lane: laneName,
      model,
      reasoningEffort,
      sandbox,
      useSilentWorkerPrompt,
      enforceStructuredOutput,
      leanMode,
      serviceTier,
      webSearch,
      longContext,
      enableImageGeneration,
      enableSubagents,
      enrichModelCatalog: Boolean(enrichedCatalogPath),
      modelVerbosity,
    });

    let invokeMode = requestedMode;
    let targetThreadId = params.thread_id || null;
    let threadReused = false;
    let autoRotatedReason = null;

    if (requestedMode === 'resume') {
      if (!targetThreadId) {
        throw new Error('thread_id is required for codex_resume.');
      }
      threadReused = true;
    } else if (requestedMode === 'fork') {
      if (!targetThreadId) {
        throw new Error('thread_id (or source_lane with an existing warm thread) is required for codex_fork.');
      }
      if (params.target_lane && this.activeLanes.has(laneKey)) {
        const busyId = this.activeLanes.get(laneKey);
        throw new Error(`Target cache lane "${laneName}" is already busy with running job ${busyId}.`);
      }
      threadReused = true;
    } else {
      if (this.activeLanes.has(laneKey)) {
        const busyId = this.activeLanes.get(laneKey);
        throw new Error(
          `Cache lane "${laneName}" for ${cwd} is busy with running job ${busyId}. Poll with codex_job_status(job_id="${busyId}") or pass a distinct lane (e.g. lane="worker-2") for parallel execution.`
        );
      }

      const existingLane = this.lanes.get(laneKey);
      if (sessionMode === 'auto' && existingLane?.thread_id) {
        const idleMs = Date.now() - (existingLane.last_used_at || 0);
        const maxIdleMs = DEFAULT_LANE_IDLE_MINUTES * 60_000;
        if ((existingLane.consecutive_failures || 0) >= 2) {
          autoRotatedReason = 'error_recovery';
        } else if ((existingLane.last_context_tokens || 0) >= autoRotateTokens) {
          autoRotatedReason = `context_limit(${existingLane.last_context_tokens}>=${autoRotateTokens})`;
        } else if (idleMs > maxIdleMs) {
          autoRotatedReason = `idle_expired(${Math.round(idleMs / 60_000)}m>${DEFAULT_LANE_IDLE_MINUTES}m)`;
        } else {
          invokeMode = 'resume';
          targetThreadId = existingLane.thread_id;
          threadReused = true;
        }
      } else if (sessionMode === 'fresh' && existingLane?.thread_id) {
        autoRotatedReason = 'explicit_fresh';
      }
    }

    if (targetThreadId && requestedMode !== 'fork' && this.activeThreads.has(targetThreadId)) {
      const busyId = this.activeThreads.get(targetThreadId);
      throw new Error(
        `Thread ${targetThreadId} is already busy with running job ${busyId}. Wait for completion before resuming.`
      );
    }

    // Prepare multimodal inputs (images, audios, videos) cleanly before spawning
    const media = this._prepareMediaInputs({
      images: params.images,
      imageDetail,
      audios: params.audios,
      videos: params.videos,
      videoMaxFrames: params.video_max_frames,
      cwd,
    });

    const spawnOpts = {
      requestedMode,
      invokeMode,
      targetThreadId,
      threadReused,
      autoRotatedReason,
      laneName,
      laneKey,
      trackLane: requestedMode === 'exec' || (requestedMode === 'fork' && Boolean(params.target_lane)),
      cwd,
      model,
      reasoningEffort,
      sandbox,
      writableDirs: params.writable_dirs,
      media,
      task: validatedTask,
      timeoutSec,
      isAsync,
      useSilentWorkerPrompt,
      enforceStructuredOutput,
      leanMode,
      serviceTier,
      webSearch,
      longContext,
      isOfficialAuth,
      autoRotateTokens,
      enableImageGeneration,
      enableSubagents,
      enrichModelCatalog,
      enrichedCatalogPath,
      modelVerbosity,
      guardConfig: {
        strictGuard,
        allowDestructive,
        allowedPaths,
        forbiddenPaths,
        ignorePaths,
        siblingAllowedPaths,
        autoRevertViolations,
        killOnScopeViolation,
        maxCommands,
        maxFilesChanged,
      },
    };

    const report = await this._spawnAndRun(spawnOpts, onProgress);

    // Transparent recovery if a persisted auto-reused thread no longer exists on disk
    if (
      !isAsync &&
      requestedMode === 'exec' &&
      threadReused &&
      report.status === 'failed' &&
      report.observed_evidence?.commands_executed?.length === 0 &&
      /not found|no recorded session|invalid thread|corrupt|rollout/i.test(
        `${report.errors.join(' ')} ${report.stderr_tail || ''}`
      )
    ) {
      this.lanes.delete(laneKey);
      this._saveLanes();
      const retryMedia = this._prepareMediaInputs({
        images: params.images,
        imageDetail,
        audios: params.audios,
        videos: params.videos,
        videoMaxFrames: params.video_max_frames,
        cwd,
      });
      return await this._spawnAndRun(
        {
          ...spawnOpts,
          media: retryMedia,
          invokeMode: 'exec',
          targetThreadId: null,
          threadReused: false,
          autoRotatedReason: 'stale_thread_recovered',
        },
        onProgress
      );
    }

    return report;
  }

  _triggerGuardKill(job, reason, offendingCommand = null, stopKind = 'destructive_command') {
    if (job.done || job.guardState.blockedReason) return;
    job.guardState.stopKind = stopKind;
    job.guardState.securityBlocked = true;
    job.guardState.blockedReason = reason;
    job.guardState.offendingCommand = offendingCommand
      ? truncateText(offendingCommand, 300)
      : null;
    job.status = 'guard_blocked';
    job.errors.push(`GUARD BLOCKED: ${reason}`);
    if (job.child?.pid) {
      killProcessTree(job.child.pid);
    }
  }

  _triggerBudgetStop(job, reason, offendingCommand = null) {
    if (job.done || job.guardState.blockedReason) return;
    job.guardState.stopKind = 'command_budget';
    job.guardState.budgetReached = true;
    job.guardState.blockedReason = reason;
    job.guardState.offendingCommand = offendingCommand
      ? truncateText(offendingCommand, 300)
      : null;
    job.status = 'budget_reached';
    job.warnings.push(`BUDGET STOP: ${reason}`);
    if (job.child?.pid) {
      killProcessTree(job.child.pid);
    }
  }

  _checkPathViolation(relPath, guardConfig, cwd) {
    const norm = normalizeRelPath(relPath, cwd);
    if (!norm) return null;
    if (norm.startsWith('..')) {
      return { path: norm, reason: 'outside_workspace_root' };
    }
    if (guardConfig.forbiddenPaths.length > 0 && pathMatchesAny(norm, guardConfig.forbiddenPaths, cwd)) {
      return { path: norm, reason: 'matches_forbidden_paths' };
    }
    if (guardConfig.allowedPaths.length > 0 && !pathMatchesAny(norm, guardConfig.allowedPaths, cwd)) {
      return { path: norm, reason: 'outside_allowed_paths' };
    }
    return null;
  }

  _collectOverlappingSiblingPaths(job) {
    const patterns = new Set(job.guardConfig?.siblingAllowedPaths || []);
    const myStart = job.startedAt || 0;
    const myEnd = job.finishedAt || Date.now();
    const myCwdKey = job.cwdKey || normalizeCwdKey(job.cwd);

    for (const other of this.jobs.values()) {
      if (other.id === job.id) continue;
      const otherCwd = other.cwd || other.persistedReport?.cwd;
      if (!otherCwd || normalizeCwdKey(otherCwd) !== myCwdKey) continue;

      const otherStart = other.startedAt ?? 0;
      const otherEnd = other.done ? (other.finishedAt ?? 0) : Date.now();
      if (!otherStart || !otherEnd) continue;

      if (otherStart <= myEnd + 1500 && otherEnd + 1500 >= myStart) {
        const otherAllowed =
          other.guardConfig?.allowedPaths ||
          other.persistedReport?.guard_audit?.allowed_paths ||
          [];
        for (const p of otherAllowed) {
          if (p) patterns.add(p);
        }
        for (const ev of other.observedFileEvents || []) {
          const rel = normalizeRelPath(ev.path, job.cwd);
          if (rel) patterns.add(rel);
        }
      }
    }

    return [...patterns];
  }

  _auditAndEnforcePostRunScope(job) {
    const gc = job.guardConfig;
    const gs = job.guardState;

    const changedEntries = new Map();
    for (const ev of job.observedFileEvents || []) {
      const rel = normalizeRelPath(ev.path, job.cwd);
      if (rel) changedEntries.set(rel, { path: rel, kind: ev.kind, source: 'event' });
    }

    let gitDelta = [];
    let gitDiffStat = null;
    if (job.afterGit) {
      const g = diffGitStates(job.beforeGit, job.afterGit, job.cwd);
      gitDelta = g.delta;
      gitDiffStat = g.diffStat;
      for (const entry of gitDelta) {
        const code = entry.slice(0, 2).trim();
        const p = normalizeRelPath(entry.replace(/^[A-Z? ]+\s+/, '').trim(), job.cwd);
        if (p) {
          changedEntries.set(p, {
            path: p,
            kind: code === '??' ? 'created' : code || 'changed',
            source: 'git',
            gitCode: code,
          });
        }
      }
    } else if (job.beforeFs && job.afterFs) {
      for (const ch of diffFsSnapshots(job.beforeFs, job.afterFs, job.cwd, job.startedAt)) {
        const rel = normalizeRelPath(ch.path, job.cwd);
        if (rel) {
          changedEntries.set(rel, {
            path: rel,
            kind: ch.kind,
            source: 'fs',
            birthtimeMs: ch.birthtimeMs || 0,
            mtimeMs: ch.mtimeMs || 0,
          });
        }
      }
    }

    const violations = [];
    const autoReverted = [];
    const ignoredSiblingPaths = [];
    const ignoredTransientFiles = [];
    const ignoredExplicitPaths = [];
    const ownEventPaths = new Set(
      (job.observedFileEvents || []).map((ev) => comparePathStr(normalizeRelPath(ev.path, job.cwd)))
    );
    const effectiveSiblingPaths = this._collectOverlappingSiblingPaths(job);

    for (const [key, item] of [...changedEntries.entries()]) {
      const isOwnEvent = ownEventPaths.has(comparePathStr(item.path));
      const inOwnAllowed =
        gc.allowedPaths.length > 0 && pathMatchesAny(item.path, gc.allowedPaths, job.cwd);

      if (!isOwnEvent && !inOwnAllowed && isTransientTempPath(item.path)) {
        changedEntries.delete(key);
        ignoredTransientFiles.push(item.path);
        continue;
      }

      if (
        !isOwnEvent &&
        !inOwnAllowed &&
        gc.ignorePaths?.length > 0 &&
        pathMatchesAny(item.path, gc.ignorePaths, job.cwd)
      ) {
        changedEntries.delete(key);
        ignoredExplicitPaths.push(item.path);
        continue;
      }

      if (
        item.source !== 'event' &&
        !isOwnEvent &&
        !inOwnAllowed &&
        effectiveSiblingPaths.length > 0 &&
        pathMatchesAny(item.path, effectiveSiblingPaths, job.cwd)
      ) {
        changedEntries.delete(key);
        ignoredSiblingPaths.push(item.path);
        continue;
      }

      const v = this._checkPathViolation(item.path, gc, job.cwd);
      if (!v) continue;
      violations.push({ path: item.path, kind: item.kind, reason: v.reason });

      if (gc.autoRevertViolations) {
        const abs = path.resolve(job.cwd, item.path);
        const insideWorkspace = !path.relative(job.cwd, abs).startsWith('..');
        if (!insideWorkspace) continue;

        if (job.afterGit) {
          const wasDirtyBefore = job.beforeGit?.statusMap?.has(item.path);
          if (!wasDirtyBefore) {
            if (item.gitCode === '??' || item.kind === 'created') {
              try {
                fs.rmSync(abs, { recursive: true, force: true });
                autoReverted.push({ path: item.path, action: 'deleted_untracked' });
              } catch {}
            } else {
              const res = execQuick('git', ['checkout', '--', item.path], { cwd: job.cwd });
              if (res !== null) {
                autoReverted.push({ path: item.path, action: 'git_checkout_restored' });
              }
            }
          }
        } else if (item.kind === 'created') {
          // Non-Git safety lock: NEVER delete a file unless proven created during this job
          // (either via Codex's own file_change event or birthtimeMs/mtimeMs >= job.startedAt - 2000).
          let provenNewlyCreated = isOwnEvent;
          if (!provenNewlyCreated) {
            try {
              const st = fs.statSync(abs);
              const birthOrMod = st.birthtimeMs || st.mtimeMs || 0;
              provenNewlyCreated = birthOrMod >= job.startedAt - 2000;
            } catch {
              provenNewlyCreated = false;
            }
          }
          // Extra guard for forbidden_paths in non-Git workspaces: never blindly delete files
          // inside forbidden_paths unless Codex itself emitted file_change or referenced the path
          // in an executed command (prevents deleting concurrent external downloads in data_raw/).
          if (provenNewlyCreated && !isOwnEvent && v.reason === 'matches_forbidden_paths') {
            const base = path.basename(item.path).toLowerCase();
            const relLower = item.path.toLowerCase();
            const touchedByCmd = (job.observedCommands || []).some((c) => {
              const cmdLower = String(c.command || '').toLowerCase();
              return cmdLower.includes(base) || cmdLower.includes(relLower);
            });
            if (!touchedByCmd) {
              provenNewlyCreated = false;
            }
          }
          if (provenNewlyCreated) {
            try {
              fs.rmSync(abs, { recursive: true, force: true });
              autoReverted.push({ path: item.path, action: 'deleted_created' });
            } catch {}
          }
        }
      }
    }

    if (autoReverted.length > 0) {
      if (job.afterGit) {
        job.afterGit = captureGitState(job.cwd);
        const g = diffGitStates(job.beforeGit, job.afterGit, job.cwd);
        gitDelta = g.delta;
        gitDiffStat = g.diffStat;
      } else if (job.beforeFs) {
        job.afterFs = captureFsSnapshot(job.cwd);
      }
      for (const rev of autoReverted) {
        changedEntries.delete(rev.path);
      }
    }

    let maxFilesExceeded = false;
    if (gc.maxFilesChanged && changedEntries.size > gc.maxFilesChanged) {
      maxFilesExceeded = true;
      violations.push({
        path: '*',
        kind: 'count',
        reason: `max_files_changed_exceeded(${changedEntries.size}>${gc.maxFilesChanged})`,
      });
    }

    gs.scopeViolations = violations;
    gs.autoRevertedFiles = autoReverted;
    gs.ignoredSiblingPaths = ignoredSiblingPaths;
    gs.ignoredTransientFiles = ignoredTransientFiles;
    gs.ignoredExplicitPaths = ignoredExplicitPaths;
    gs.maxFilesExceeded = maxFilesExceeded;
    gs.passed =
      !gs.securityBlocked && !gs.loopDetected && violations.length === 0 && !maxFilesExceeded;

    if (job.status === 'timed_out' && gs.stopKind === 'none') {
      gs.stopKind = 'timeout';
    }

    if (!gs.passed && (job.status === 'completed' || job.status === 'budget_reached')) {
      job.status = 'guard_blocked';
      if (gs.stopKind === 'none' || gs.stopKind === 'command_budget') {
        gs.stopKind = 'scope_violation';
      }
      if (violations.length > 0 && !gs.securityBlocked) {
        gs.securityBlocked = true;
        gs.blockedReason = `Scope violation on ${violations.length} path(s): ${violations
          .map((v) => `${v.path} (${v.reason})`)
          .join(', ')}`;
        job.errors.push(`GUARD BLOCKED: ${gs.blockedReason}`);
      }
    }

    job.finalFilesChanged = [...changedEntries.values()].map(({ path: p, kind }) => ({
      path: p,
      kind,
    }));
    job.finalGitDelta = gitDelta;
    job.finalGitDiffStat = gitDiffStat;
  }

  _handleCommandStarted(job, cmdStr, onProgress) {
    const gc = job.guardConfig;
    job.activeCommand = truncateText(cmdStr, 200);

    if (gc.strictGuard && !gc.allowDestructive) {
      const hitRule = checkDangerousCommand(cmdStr);
      if (hitRule) {
        this._triggerGuardKill(
          job,
          `Forbidden destructive command rule "${hitRule}"`,
          cmdStr,
          'destructive_command'
        );
        return;
      }
    }

    if (gc.strictGuard && job.observedCommands.length + 1 > gc.maxCommands) {
      this._triggerBudgetStop(
        job,
        `Reached max_commands budget (${gc.maxCommands})`,
        cmdStr
      );
      return;
    }

    onProgress?.(job.eventCount, `Exec: ${job.activeCommand}`);
  }

  _handleCommandCompleted(job, cmdStr, exitCode, aggregatedOutput, onProgress) {
    const gc = job.guardConfig;
    const gs = job.guardState;
    job.activeCommand = null;
    const maxOut = exitCode === 0 ? 350 : 1200;
    job.observedCommands.push({
      command: truncateText(cmdStr, 400),
      exit_code: exitCode,
      output_preview: truncateText(aggregatedOutput || '', maxOut),
    });

    if (gc.strictGuard) {
      const normCmd = cmdStr.replace(/\s+/g, ' ').trim();
      if (typeof exitCode === 'number' && exitCode !== 0) {
        if (gs.lastFailedCmd === normCmd) {
          gs.identicalFailStreak++;
        } else {
          gs.lastFailedCmd = normCmd;
          gs.identicalFailStreak = 1;
        }
        if (gs.identicalFailStreak >= DEFAULT_MAX_IDENTICAL_FAILS) {
          gs.loopDetected = true;
          this._triggerGuardKill(
            job,
            `Spin-loop detected: identical failing command repeated ${gs.identicalFailStreak} times without progress`,
            cmdStr,
            'spin_loop'
          );
          return;
        }
      } else {
        gs.lastFailedCmd = null;
        gs.identicalFailStreak = 0;
      }
    }

    onProgress?.(
      job.eventCount,
      `Done (exit=${exitCode ?? '?'}): ${truncateText(cmdStr, 100)}`
    );
  }

  _handleFileChangeCompleted(job, changes) {
    const gc = job.guardConfig;
    const gs = job.guardState;
    gs.lastFailedCmd = null;
    gs.identicalFailStreak = 0;

    for (const ch of changes) {
      const rel = normalizeRelPath(ch.path || ch.file_path || '', job.cwd);
      const rawKind = ch.kind;
      const kind =
        typeof rawKind === 'string'
          ? rawKind
          : typeof rawKind?.type === 'string'
            ? rawKind.type
            : ch.type || 'modified';
      job.observedFileEvents.push({ path: rel || 'unknown', kind });

      if (gc.killOnScopeViolation && rel) {
        const v = this._checkPathViolation(rel, gc, job.cwd);
        if (v) {
          this._triggerGuardKill(
            job,
            `Live file-scope violation on "${rel}" (${v.reason})`,
            null,
            'scope_violation'
          );
          return;
        }
      }
    }
  }

  _handleStreamError(job, message) {
    const info = classifyStreamError(message);
    if (info.isReconnect) {
      if (job.warnings.length < 20) {
        job.warnings.push(truncateText(info.text, 260));
      }
      job.consecutiveReconnects++;
      if (info.nonRetryable && job.consecutiveReconnects >= 2) {
        job.status = 'failed';
        job.errors.push(`Non-retryable upstream API error: ${truncateText(info.text, 260)}`);
        if (job.child?.pid) killProcessTree(job.child.pid);
      } else if (job.consecutiveReconnects >= DEFAULT_MAX_CONSECUTIVE_RECONNECTS) {
        job.status = 'failed';
        job.errors.push(
          `Aborted after ${job.consecutiveReconnects} consecutive network reconnect failures: ${truncateText(info.text, 220)}`
        );
        if (job.child?.pid) killProcessTree(job.child.pid);
      }
    } else {
      job.errors.push(info.text);
    }
  }

  async _spawnAndRun(opts, onProgress) {
    const cliInfo = this.getCliVersion();
    const binary = cliInfo.binary;
    const jobId = `cx_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const logPath = path.join(this.jobsDir, `${jobId}.jsonl`);
    const lastMessagePath = path.join(this.jobsDir, `${jobId}.last.txt`);
    const metaPath = path.join(this.jobsDir, `${jobId}.meta.json`);

    const beforeGit = captureGitState(opts.cwd);
    const beforeFs = beforeGit ? null : captureFsSnapshot(opts.cwd);
    const useAppServer = Boolean(opts.media?.useAppServer);
    const transport = useAppServer ? 'app-server' : 'exec';

    const promptText = this._wrapPrompt(opts.task, {
      invokeMode: opts.invokeMode,
      enforceStructuredOutput: opts.enforceStructuredOutput,
      allowedPaths: opts.guardConfig.allowedPaths,
      forbiddenPaths: opts.guardConfig.forbiddenPaths,
      mediaManifestNotes: opts.media?.manifestNotes,
      reasoningEffort: opts.reasoningEffort,
    });

    const job = {
      id: jobId,
      mode: opts.invokeMode,
      transport,
      laneName: opts.laneName,
      laneKey: opts.laneKey,
      threadReused: opts.threadReused,
      autoRotatedReason: opts.autoRotatedReason,
      autoRotateTokens: opts.autoRotateTokens,
      cwd: opts.cwd,
      cwdKey: normalizeCwdKey(opts.cwd),
      model: opts.model,
      reasoningEffort: opts.reasoningEffort,
      serviceTier: opts.serviceTier || null,
      enableSubagents: Boolean(opts.enableSubagents),
      sandbox: opts.sandbox,
      webSearch: opts.webSearch,
      longContext: opts.longContext,
      isOfficialAuth: opts.isOfficialAuth,
      binary,
      logPath,
      lastMessagePath,
      metaPath,
      threadId: opts.invokeMode === 'fork' ? null : opts.targetThreadId || null,
      sourceThreadId: opts.invokeMode === 'fork' ? opts.targetThreadId : null,
      status: 'running',
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      _lastLiveRolloutReadAt: 0,
      finishedAt: null,
      exitCode: null,
      signal: null,
      beforeGit,
      beforeFs,
      afterGit: null,
      afterFs: null,
      finalFilesChanged: null,
      finalGitDelta: [],
      finalGitDiffStat: null,
      observedCommands: [],
      observedFileEvents: [],
      observedToolCalls: {},
      observedImageViews: [],
      observedImagesGenerated: [],
      observedWebSearches: [],
      activeCommand: null,
      eventCount: 0,
      lastAgentMessage: null,
      lastCommentary: null,
      usage: null,
      rolloutStats: null,
      errors: [],
      warnings: [],
      consecutiveReconnects: 0,
      stderrTail: '',
      child: null,
      timeoutTimer: null,
      done: false,
      waiters: [],
      enforceStructuredOutput: opts.enforceStructuredOutput,
      trackLane: opts.trackLane,
      mediaStats: {
        images: opts.media?.resolvedImages?.length || 0,
        audios: opts.media?.resolvedAudios?.length || 0,
        videos: opts.media?.manifestNotes?.length || 0,
      },
      guardConfig: opts.guardConfig,
      guardState: {
        passed: true,
        stopKind: 'none',
        securityBlocked: false,
        budgetReached: false,
        blockedReason: null,
        offendingCommand: null,
        scopeViolations: [],
        autoRevertedFiles: [],
        ignoredSiblingPaths: [],
        ignoredTransientFiles: [],
        ignoredExplicitPaths: [],
        maxFilesExceeded: false,
        loopDetected: false,
        lastFailedCmd: null,
        identicalFailStreak: 0,
      },
    };

    if (job.trackLane) {
      this.activeLanes.set(opts.laneKey, jobId);
    }
    if (job.threadId) {
      this.activeThreads.set(job.threadId, jobId);
    }

    const logStream = fs.createWriteStream(logPath, { flags: 'a', encoding: 'utf8' });

    const finalize = (status, exitCode, signal) => {
      if (job.done) return;
      job.done = true;
      job.finishedAt = Date.now();
      job.exitCode = exitCode;
      job.signal = signal || null;
      job.activeCommand = null;

      if (job.timeoutTimer) {
        clearTimeout(job.timeoutTimer);
        job.timeoutTimer = null;
      }

      if (job.trackLane && this.activeLanes.get(job.laneKey) === jobId) {
        this.activeLanes.delete(job.laneKey);
      }
      if (job.threadId && this.activeThreads.get(job.threadId) === jobId) {
        this.activeThreads.delete(job.threadId);
      }

      if (job.status === 'running') {
        job.status = status;
      }

      job.afterGit = captureGitState(opts.cwd);
      job.afterFs = job.afterGit ? null : captureFsSnapshot(opts.cwd);

      this._auditAndEnforcePostRunScope(job);

      try {
        if (!useAppServer && fs.existsSync(lastMessagePath)) {
          const fileMsg = fs.readFileSync(lastMessagePath, 'utf8').trim();
          if (fileMsg) job.lastAgentMessage = fileMsg;
        }
      } catch {}

      if (job.threadId) {
        const fallbackWin = job.longContext
          ? job.isOfficialAuth
            ? OFFICIAL_LONG_CONTEXT_WINDOW
            : LONG_CONTEXT_WINDOW
          : DEFAULT_CONTEXT_WINDOW;
        job.rolloutStats = readRolloutCacheStats(job.threadId, fallbackWin);
        if (job.rolloutStats?.turn_viewed_images?.length) {
          for (const p of job.rolloutStats.turn_viewed_images) {
            if (!job.observedImageViews.includes(p)) {
              job.observedImageViews.push(p);
            }
          }
        }
        if (job.rolloutStats?.turn_web_searches?.length && job.observedWebSearches.length === 0) {
          job.observedWebSearches.push(...job.rolloutStats.turn_web_searches);
        }
        if (
          job.rolloutStats?.turn_images_generated?.length &&
          job.observedImagesGenerated.length === 0
        ) {
          job.observedImagesGenerated.push(...job.rolloutStats.turn_images_generated);
        }
      }

      this._updateLaneAfterJob(job);

      try {
        logStream.end();
      } catch {}

      try {
        opts.media?.cleanup?.();
      } catch {}

      const report = this.buildJobReport(job);
      try {
        fs.writeFileSync(metaPath, JSON.stringify(report, null, 2), 'utf8');
      } catch {}
      job.persistedReport = report;

      this._completedSincePrune++;
      if (this._completedSincePrune >= 10) {
        this._completedSincePrune = 0;
        this._pruneStoredJobs();
      }

      for (const resolve of job.waiters) {
        resolve(report);
      }
      job.waiters = [];
    };

    const args = useAppServer
      ? this._buildAppServerArgs({
          reasoningEffort: opts.reasoningEffort,
          sandbox: opts.sandbox,
          useSilentWorkerPrompt: opts.useSilentWorkerPrompt,
          leanMode: opts.leanMode,
          serviceTier: opts.serviceTier,
          webSearch: opts.webSearch,
          longContext: opts.longContext,
          isOfficialAuth: opts.isOfficialAuth,
          enableImageGeneration: opts.enableImageGeneration,
          enableSubagents: opts.enableSubagents,
          enrichedCatalogPath: opts.enrichedCatalogPath,
          modelVerbosity: opts.modelVerbosity,
          cliSupports0180Features: cliInfo.supportsNativeFlags,
        })
      : this._buildExecArgs({
          invokeMode: opts.invokeMode,
          threadId: opts.targetThreadId,
          cwd: opts.cwd,
          model: opts.model,
          reasoningEffort: opts.reasoningEffort,
          sandbox: opts.sandbox,
          writableDirs: opts.writableDirs,
          resolvedImages: opts.media?.resolvedImages,
          lastMessagePath,
          useSilentWorkerPrompt: opts.useSilentWorkerPrompt,
          enforceStructuredOutput: opts.enforceStructuredOutput,
          leanMode: opts.leanMode,
          serviceTier: opts.serviceTier,
          webSearch: opts.webSearch,
          longContext: opts.longContext,
          isOfficialAuth: opts.isOfficialAuth,
          enableImageGeneration: opts.enableImageGeneration,
          enableSubagents: opts.enableSubagents,
          enrichedCatalogPath: opts.enrichedCatalogPath,
          modelVerbosity: opts.modelVerbosity,
          useNativeCliFlags: cliInfo.supportsNativeFlags,
        });

    const child = spawn(binary, args, {
      cwd: opts.cwd,
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    job.child = child;
    this.jobs.set(jobId, job);

    child.stdin.on('error', () => {});
    child.stderr.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      job.stderrTail = (job.stderrTail + s).slice(-8192);
    });

    if (useAppServer) {
      this._wireAppServerSession(child, job, opts, promptText, logStream, finalize, onProgress);
    } else {
      child.stdin.end(promptText, 'utf8');
      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        logStream.write(line + '\n');
        job.eventCount++;
        job.lastActivityAt = Date.now();
        this._handleExecJsonlLine(job, line, onProgress);
      });
      child.on('close', (code, signal) => {
        const ok = code === 0 && job.errors.length === 0;
        finalize(ok ? 'completed' : 'failed', code, signal);
      });
    }

    job.timeoutTimer = setTimeout(() => {
      if (!job.done) {
        job.status = 'timed_out';
        job.errors.push(`Timed out after ${opts.timeoutSec}s; worker process tree terminated.`);
        killProcessTree(child.pid);
        finalize('timed_out', -1, 'TIMEOUT');
      }
    }, opts.timeoutSec * 1000);
    job.timeoutTimer.unref();

    child.on('error', (err) => {
      job.errors.push(`Failed to spawn Codex binary: ${err.message}`);
      finalize('failed', -1, null);
    });

    if (opts.isAsync) {
      return {
        job_id: jobId,
        thread_id: job.threadId,
        lane: job.laneName,
        transport,
        thread_reused: job.threadReused,
        auto_rotated_reason: job.autoRotatedReason,
        status: 'running',
        model: job.model,
        reasoning_effort: job.reasoningEffort,
        sandbox: job.sandbox,
        cwd: job.cwd,
        guard_config: {
          strict_guard: opts.guardConfig.strictGuard,
          allowed_paths: opts.guardConfig.allowedPaths,
          forbidden_paths: opts.guardConfig.forbiddenPaths,
          max_commands: opts.guardConfig.maxCommands,
        },
        log_path: logPath,
      };
    }

    return await this.waitForJob(jobId, opts.timeoutSec + 5);
  }

  _wireAppServerSession(child, job, opts, promptText, logStream, finalize, onProgress) {
    const send = (obj) => {
      try {
        if (!child.killed && child.stdin.writable) {
          child.stdin.write(JSON.stringify(obj) + '\n');
        }
      } catch {}
    };

    const outputSchema =
      opts.enforceStructuredOutput && fs.existsSync(this.outputSchemaPath)
        ? safeReadJson(this.outputSchemaPath)
        : undefined;

    const buildSandboxPolicy = () => {
      if (opts.sandbox === 'danger-full-access') return { type: 'dangerFullAccess' };
      if (opts.sandbox === 'read-only') return { type: 'readOnly', networkAccess: false };
      const extraRoots = (opts.writableDirs || []).filter(Boolean).map((d) => path.resolve(d));
      if (extraRoots.length > 0) {
        return {
          type: 'workspaceWrite',
          writableRoots: [opts.cwd, ...extraRoots],
          networkAccess: true,
          excludeSlashTmp: false,
          excludeTmpdirEnvVar: false,
        };
      }
      return undefined;
    };

    const buildTurnInput = () => {
      const items = [];
      for (const img of opts.media?.resolvedImages || []) {
        items.push({
          type: 'localImage',
          path: img.path,
          detail: img.detail && img.detail !== 'auto' ? img.detail : null,
        });
      }
      for (const aud of opts.media?.resolvedAudios || []) {
        items.push({
          type: 'localAudio',
          path: aud.path,
        });
      }
      items.push({ type: 'text', text: promptText });
      return items;
    };

    let turnSettled = false;
    const finishAppTurn = (okStatus, exitCode = 0) => {
      if (turnSettled) return;
      turnSettled = true;
      if (child.pid) {
        killProcessTree(child.pid);
      }
      finalize(okStatus, exitCode, null);
    };

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      logStream.write(line + '\n');
      job.eventCount++;
      job.lastActivityAt = Date.now();

      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }

      if (msg.id === 1) {
        if (msg.error) {
          job.errors.push(`app-server initialize error: ${msg.error.message || JSON.stringify(msg.error)}`);
          finishAppTurn('failed', 1);
          return;
        }
        send({ jsonrpc: '2.0', method: 'initialized' });
        const commonThreadParams = {
          model: opts.model,
          cwd: opts.cwd,
          approvalPolicy: 'never',
          sandbox: opts.sandbox,
          ...(opts.serviceTier ? { serviceTier: opts.serviceTier } : {}),
        };
        if (opts.invokeMode === 'resume') {
          send({
            jsonrpc: '2.0',
            id: 2,
            method: 'thread/resume',
            params: { ...commonThreadParams, threadId: opts.targetThreadId, excludeTurns: true },
          });
        } else if (opts.invokeMode === 'fork') {
          send({
            jsonrpc: '2.0',
            id: 2,
            method: 'thread/fork',
            params: { ...commonThreadParams, threadId: opts.targetThreadId, excludeTurns: true },
          });
        } else {
          send({
            jsonrpc: '2.0',
            id: 2,
            method: 'thread/start',
            params: { ...commonThreadParams, ephemeral: false },
          });
        }
        return;
      }

      if (msg.id === 2) {
        if (msg.error) {
          job.errors.push(`app-server thread setup error: ${msg.error.message || JSON.stringify(msg.error)}`);
          finishAppTurn('failed', 1);
          return;
        }
        const tid = msg.result?.thread?.id || opts.targetThreadId;
        if (tid) {
          job.threadId = tid;
          this.activeThreads.set(tid, job.id);
          onProgress?.(
            job.eventCount,
            `Thread ${opts.invokeMode === 'fork' ? 'forked' : job.threadReused ? 'resumed' : 'started'} (${tid})`
          );
        }
        const turnParams = {
          threadId: job.threadId,
          effort: opts.reasoningEffort,
          input: buildTurnInput(),
          ...(outputSchema ? { outputSchema } : {}),
          ...(buildSandboxPolicy() ? { sandboxPolicy: buildSandboxPolicy() } : {}),
        };
        send({ jsonrpc: '2.0', id: 3, method: 'turn/start', params: turnParams });
        return;
      }

      if (msg.id === 3 && msg.error) {
        job.errors.push(`app-server turn/start error: ${msg.error.message || JSON.stringify(msg.error)}`);
        finishAppTurn('failed', 1);
        return;
      }

      if (!msg.method) return;

      if (msg.method === 'error') {
        const errMsg = msg.params?.error?.message || msg.params?.message || JSON.stringify(msg.params);
        this._handleStreamError(job, errMsg);
        return;
      }

      if (msg.method === 'thread/tokenUsage/updated' && msg.params?.tokenUsage?.total) {
        const t = msg.params.tokenUsage.total;
        job.usage = {
          input_tokens: Number(t.inputTokens || 0),
          cached_input_tokens: Number(t.cachedInputTokens || 0),
          output_tokens: Number(t.outputTokens || 0),
          reasoning_output_tokens: Number(t.reasoningOutputTokens || 0),
        };
        return;
      }

      if (msg.method === 'turn/completed') {
        job.consecutiveReconnects = 0;
        const tStatus = msg.params?.turn?.status;
        if (msg.params?.turn?.error) {
          const em = msg.params.turn.error.message || JSON.stringify(msg.params.turn.error);
          job.errors.push(em);
        }
        const ok = tStatus === 'completed' && job.errors.length === 0;
        finishAppTurn(ok ? 'completed' : 'failed', ok ? 0 : 1);
        return;
      }

      const item = msg.params?.item;
      if (!item) return;
      job.consecutiveReconnects = 0;

      if (msg.method === 'item/started' && item.type === 'commandExecution') {
        this._handleCommandStarted(job, item.command || '', onProgress);
        return;
      }

      if (msg.method === 'item/completed') {
        if (item.type === 'commandExecution') {
          this._handleCommandCompleted(
            job,
            item.command || '',
            item.exitCode ?? null,
            item.aggregatedOutput || '',
            onProgress
          );
        } else if (item.type === 'fileChange') {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          this._handleFileChangeCompleted(job, changes);
        } else if (item.type === 'imageView' && item.path) {
          const normImg = normalizeViewedImagePath(item.path);
          if (normImg && !job.observedImageViews.includes(normImg)) {
            job.observedImageViews.push(normImg);
          }
        } else if (item.type === 'imageGeneration') {
          job.observedImagesGenerated.push({
            saved_path: item.savedPath || null,
            status: item.status || 'completed',
            revised_prompt: item.revisedPrompt ? truncateText(item.revisedPrompt, 200) : null,
          });
        } else if (item.type === 'webSearch') {
          job.observedWebSearches.push({
            query: truncateText(item.query || '', 180),
            action: item.action?.type || 'search',
          });
        } else if (item.type === 'agentMessage' && typeof item.text === 'string') {
          if (item.phase === 'commentary') {
            job.lastCommentary = truncateText(item.text, 300);
          } else {
            job.lastAgentMessage = item.text;
          }
        }
      }
    });

    child.on('close', (code, signal) => {
      if (!turnSettled) {
        const ok = code === 0 && job.errors.length === 0 && Boolean(job.lastAgentMessage);
        finalize(ok ? 'completed' : 'failed', code, signal);
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'codex-executor', version: PLUGIN_VERSION },
        capabilities: { experimentalApi: true },
      },
    });
  }

  _updateLaneAfterJob(job) {
    if (!job.threadId) return;
    if (job.status === 'guard_blocked') return;

    let targetKey = job.trackLane ? job.laneKey : null;
    if (!targetKey) {
      for (const [k, rec] of this.lanes.entries()) {
        if (rec.thread_id === job.threadId) {
          targetKey = k;
          break;
        }
      }
    }
    if (!targetKey) return;

    const prev = this.lanes.get(targetKey);
    const sameThread = prev && prev.thread_id === job.threadId;
    const rs = job.rolloutStats;
    const ok = job.status === 'completed';
    const preserveHotOnSoftStop =
      (job.status === 'timed_out' ||
        job.status === 'cancelled' ||
        job.status === 'budget_reached') &&
      (job.observedCommands?.length || 0) > 0;

    const nextRec = {
      lane_key: targetKey,
      lane: sameThread ? prev.lane : job.laneName,
      cwd: job.cwd,
      model: job.model,
      reasoning_effort: job.reasoningEffort,
      service_tier: job.serviceTier || null,
      enable_subagents: Boolean(job.enableSubagents),
      sandbox: job.sandbox,
      web_search: job.webSearch,
      long_context: Boolean(job.longContext),
      context_window:
        rs?.context_window ||
        (job.longContext
          ? job.isOfficialAuth
            ? OFFICIAL_LONG_CONTEXT_WINDOW
            : LONG_CONTEXT_WINDOW
          : DEFAULT_CONTEXT_WINDOW),
      thread_id: job.threadId,
      turns: (sameThread ? prev.turns || 0 : 0) + 1,
      last_context_tokens:
        rs?.last_context_tokens ?? (sameThread ? prev.last_context_tokens || 0 : 0),
      last_call_cache_hit_pct:
        rs?.last_call_cache_hit_pct ?? (sameThread ? prev.last_call_cache_hit_pct ?? null : null),
      total_input_tokens:
        rs?.thread_total_input_tokens ??
        (sameThread ? prev.total_input_tokens || 0 : 0) + (job.usage?.input_tokens || 0),
      total_cached_tokens:
        rs?.thread_total_cached_tokens ??
        (sameThread ? prev.total_cached_tokens || 0 : 0) + (job.usage?.cached_input_tokens || 0),
      created_at: sameThread ? prev.created_at : job.startedAt,
      last_used_at: job.finishedAt || Date.now(),
      last_status: job.status,
      consecutive_failures:
        ok || preserveHotOnSoftStop
          ? 0
          : (sameThread ? prev.consecutive_failures || 0 : 0) + 1,
    };

    this.lanes.set(targetKey, nextRec);
    this._saveLanes();
  }

  _handleExecJsonlLine(job, line, onProgress) {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }

    if (evt.type === 'thread.started' && evt.thread_id) {
      job.threadId = evt.thread_id;
      this.activeThreads.set(job.threadId, job.id);
      onProgress?.(
        job.eventCount,
        `Thread ${job.mode === 'fork' ? 'forked' : job.threadReused ? 'resumed' : 'started'} (${evt.thread_id})`
      );
      return;
    }

    if (evt.type === 'turn.completed' && evt.usage) {
      job.consecutiveReconnects = 0;
      job.usage = evt.usage;
      return;
    }

    if (evt.type === 'turn.failed') {
      job.errors.push(evt.error?.message || JSON.stringify(evt));
      return;
    }

    if (evt.type === 'error') {
      this._handleStreamError(job, evt.message || evt.error?.message || JSON.stringify(evt));
      return;
    }

    const item = evt.item;
    if (!item) return;

    job.consecutiveReconnects = 0;

    if (evt.type === 'item.started' && item.type === 'command_execution') {
      this._handleCommandStarted(job, item.command || '', onProgress);
      return;
    }

    if (evt.type === 'item.completed') {
      if (item.type === 'command_execution') {
        this._handleCommandCompleted(
          job,
          item.command || '',
          item.exit_code ?? null,
          item.aggregated_output || '',
          onProgress
        );
      } else if (item.type === 'file_change') {
        const changes = Array.isArray(item.changes)
          ? item.changes
          : item.path || item.file_path
            ? [{ path: item.path || item.file_path, kind: item.kind || 'modified' }]
            : [];
        this._handleFileChangeCompleted(job, changes);
      } else if (item.type === 'tool_call') {
        const toolName = String(item.tool || item.name || 'unknown');
        if (!job.observedToolCalls) job.observedToolCalls = {};
        job.observedToolCalls[toolName] = (job.observedToolCalls[toolName] || 0) + 1;
      } else if ((item.type === 'image_view' || item.type === 'imageView') && item.path) {
        const normImg = normalizeViewedImagePath(item.path);
        if (normImg && !job.observedImageViews.includes(normImg)) {
          job.observedImageViews.push(normImg);
        }
      } else if (item.type === 'image_generation' || item.type === 'imageGeneration') {
        job.observedImagesGenerated.push({
          saved_path: item.saved_path || item.savedPath || null,
          status: item.status || 'completed',
          revised_prompt:
            item.revised_prompt || item.revisedPrompt
              ? truncateText(item.revised_prompt || item.revisedPrompt, 200)
              : null,
        });
      } else if (item.type === 'web_search' || item.type === 'webSearch') {
        job.observedWebSearches.push({
          query: truncateText(item.query || '', 180),
          action: item.action?.type || 'search',
        });
      } else if (item.type === 'agent_message' && typeof item.text === 'string') {
        if (item.phase === 'commentary') {
          job.lastCommentary = truncateText(item.text, 300);
        } else {
          job.lastAgentMessage = item.text;
        }
      }
    }
  }

  async waitForJob(jobId, waitSec = 0) {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`Unknown job_id: ${jobId}`);
    }
    if (job.done) {
      return job.persistedReport || this.buildJobReport(job);
    }
    if (!waitSec || waitSec <= 0) {
      return this.buildJobReport(job);
    }

    return await new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          job.waiters = job.waiters.filter((w) => w !== onDone);
          resolve(this.buildJobReport(job));
        }
      }, waitSec * 1000);
      timer.unref();

      const onDone = (report) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(report);
        }
      };
      job.waiters.push(onDone);
    });
  }

  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`Unknown job_id: ${jobId}`);
    }
    if (job.done) {
      return {
        job_id: jobId,
        cancelled: false,
        reason: `Already finished (${job.persistedReport?.status || job.status}).`,
      };
    }
    job.status = 'cancelled';
    job.errors.push('Cancelled by Master Controller.');
    if (job.child?.pid) {
      killProcessTree(job.child.pid);
    }
    return {
      job_id: jobId,
      thread_id: job.threadId,
      lane: job.laneName,
      cancelled: true,
      status: 'cancelled',
    };
  }

  listJobs(limit = 20) {
    const items = [];
    for (const job of this.jobs.values()) {
      const r = job.persistedReport || this.buildJobReport(job);
      items.push({
        job_id: r.job_id,
        thread_id: r.thread_id,
        lane: r.cache_metrics?.lane || 'default',
        transport: r.cache_metrics?.transport || 'exec',
        status: r.status,
        model: r.model,
        reasoning_effort: r.reasoning_effort,
        cwd: r.cwd,
        exit_code: r.exit_code,
        duration_ms: r.duration_ms,
        guard_passed: r.guard_audit?.passed ?? true,
        cache_hit_pct: r.cache_metrics?.last_call_cache_hit_pct ?? null,
        commands: r.observed_evidence?.commands_executed?.length ?? 0,
        files_changed: r.observed_evidence?.files_changed?.length ?? 0,
      });
    }
    return items.slice(-limit).reverse();
  }

  buildJobReport(job) {
    if (job.done && job.persistedReport && !job.child) {
      return job.persistedReport;
    }

    const durationMs = (job.finishedAt || Date.now()) - job.startedAt;
    const filesChanged =
      job.finalFilesChanged ||
      (job.observedFileEvents || []).map(({ path: p, kind }) => ({ path: p, kind }));

    const failedCommandsCount = (job.observedCommands || []).filter(
      (c) => typeof c.exit_code === 'number' && c.exit_code !== 0
    ).length;

    let workerAck = null;
    if (job.lastAgentMessage) {
      try {
        const parsed = JSON.parse(job.lastAgentMessage);
        workerAck = {
          ok: Boolean(parsed.ok),
          err: typeof parsed.err === 'string' ? parsed.err : '',
        };
      } catch {
        workerAck = { raw: truncateText(job.lastAgentMessage, 300) };
      }
    }

    if (!job.done && job.threadId) {
      const nowMs = Date.now();
      if (nowMs - (job._lastLiveRolloutReadAt || 0) >= 3000) {
        job._lastLiveRolloutReadAt = nowMs;
        const fallbackWin = job.longContext
          ? job.isOfficialAuth
            ? OFFICIAL_LONG_CONTEXT_WINDOW
            : LONG_CONTEXT_WINDOW
          : DEFAULT_CONTEXT_WINDOW;
        const liveRs = readRolloutCacheStats(job.threadId, fallbackWin);
        if (liveRs) {
          job.rolloutStats = liveRs;
          if (liveRs.turn_viewed_images?.length) {
            for (const p of liveRs.turn_viewed_images) {
              if (!job.observedImageViews.includes(p)) {
                job.observedImageViews.push(p);
              }
            }
          }
        }
      }
    }

    const rs = job.rolloutStats;
    const laneRec = job.laneKey ? this.lanes.get(job.laneKey) : null;
    const turnIn = rs ? rs.turn_input_tokens : job.usage?.input_tokens || 0;
    const turnCached = rs ? rs.turn_cached_tokens : job.usage?.cached_input_tokens || 0;
    const turnOut = rs ? rs.turn_output_tokens : job.usage?.output_tokens || 0;
    const turnReason = rs ? rs.turn_reasoning_tokens : job.usage?.reasoning_output_tokens || 0;

    const liveProgress = !job.done
      ? {
          elapsed_sec: round1(durationMs / 1000),
          idle_since_last_event_sec: round1(
            Math.max(0, Date.now() - (job.lastActivityAt || job.startedAt)) / 1000
          ),
          commands_completed: (job.observedCommands || []).length,
          failed_commands: failedCommandsCount,
          file_events: (job.observedFileEvents || []).length,
          ...(job.observedToolCalls && Object.keys(job.observedToolCalls).length > 0
            ? { tool_calls: { ...job.observedToolCalls } }
            : {}),
          recent_commands: (job.observedCommands || []).slice(-3).map((c) => ({
            command: truncateText(c.command || '', 120),
            exit_code: c.exit_code,
          })),
        }
      : null;

    const lastCtx = rs?.last_context_tokens ?? 0;
    const rotateThreshold = job.autoRotateTokens || DEFAULT_AUTO_ROTATE_TOKENS;
    let continuation = null;
    if (job.status === 'budget_reached' || job.status === 'timed_out') {
      const overRotate = lastCtx >= rotateThreshold;
      const hasProgress = (job.observedCommands?.length || 0) > 0 && Boolean(job.threadId);
      continuation = {
        can_resume_hot_lane: hasProgress && !overRotate,
        recommended_action: overRotate
          ? 'rotate_fresh_lane'
          : hasProgress
            ? 'resume_same_lane'
            : 'retry_smaller_scope',
        reason: overRotate
          ? `Context reached ${lastCtx} tokens (>= ${rotateThreshold}); next call on lane "${job.laneName || 'default'}" will auto-rotate to a fresh thread.`
          : hasProgress
            ? `Hot thread preserved (${job.observedCommands.length} cmds executed); call codex_exec on lane "${job.laneName || 'default'}" to continue from cached context.`
            : 'Stopped before tool progress; narrow the work order or check upstream availability.',
      };
    } else if (job.status === 'guard_blocked') {
      continuation = {
        can_resume_hot_lane: false,
        recommended_action: 'inspect_violation',
        reason: job.guardState?.blockedReason || 'Security or scope guardrail blocked execution.',
      };
    }

    return {
      job_id: job.id,
      thread_id: job.threadId,
      ...(job.sourceThreadId ? { forked_from_thread_id: job.sourceThreadId } : {}),
      status: job.status,
      model: job.model,
      reasoning_effort: job.reasoningEffort,
      sandbox: job.sandbox,
      cwd: job.cwd,
      exit_code: job.exitCode,
      duration_ms: durationMs,
      ...(liveProgress ? { live_progress: liveProgress } : {}),
      guard_audit: {
        strict_guard: Boolean(job.guardConfig?.strictGuard),
        passed: Boolean(job.guardState?.passed),
        stop_kind: job.guardState?.stopKind || 'none',
        budget_reached: Boolean(job.guardState?.budgetReached),
        blocked_reason: job.guardState?.blockedReason || null,
        offending_command: job.guardState?.offendingCommand || null,
        allowed_paths: job.guardConfig?.allowedPaths || [],
        forbidden_paths: job.guardConfig?.forbiddenPaths || [],
        scope_violations: job.guardState?.scopeViolations || [],
        auto_reverted_files: job.guardState?.autoRevertedFiles || [],
        ignored_sibling_paths: job.guardState?.ignoredSiblingPaths || [],
        ignored_transient_files: job.guardState?.ignoredTransientFiles || [],
        ignored_explicit_paths: job.guardState?.ignoredExplicitPaths || [],
        commands_count: (job.observedCommands || []).length,
        max_commands: job.guardConfig?.maxCommands ?? DEFAULT_MAX_COMMANDS,
        loop_detected: Boolean(job.guardState?.loopDetected),
      },
      observed_evidence: {
        files_changed: filesChanged,
        git_status_delta: job.finalGitDelta || [],
        git_diff_stat: job.finalGitDiffStat || null,
        commands_executed: job.observedCommands || [],
        failed_commands_count: failedCommandsCount,
        active_command: job.activeCommand || null,
        ...(job.observedToolCalls && Object.keys(job.observedToolCalls).length > 0
          ? { tool_calls: { ...job.observedToolCalls } }
          : {}),
        ...(job.lastCommentary ? { last_commentary: job.lastCommentary } : {}),
        images_viewed: job.observedImageViews || [],
        ...(job.observedImagesGenerated?.length
          ? { images_generated: job.observedImagesGenerated }
          : {}),
        web_searches: job.observedWebSearches || [],
        media_attached: job.mediaStats || { images: 0, audios: 0, videos: 0 },
      },
      worker_ack: workerAck,
      continuation,
      ...(rs?.quota_status ? { quota_status: rs.quota_status } : {}),
      cache_metrics: {
        lane: job.laneName || 'default',
        transport: job.transport || 'exec',
        ...(job.serviceTier ? { service_tier: job.serviceTier } : {}),
        long_context: Boolean(job.longContext),
        web_search: job.webSearch || DEFAULT_WEB_SEARCH,
        thread_reused: Boolean(job.threadReused),
        auto_rotated_reason: job.autoRotatedReason || null,
        turns_on_thread: laneRec?.turns || 1,
        turn_api_calls: rs?.turn_api_calls ?? null,
        turn_input_tokens: turnIn,
        turn_cached_tokens: turnCached,
        turn_cache_hit_pct: turnIn > 0 ? round1((100 * turnCached) / turnIn) : 0,
        last_call_cache_hit_pct: rs?.last_call_cache_hit_pct ?? null,
        last_context_tokens: rs?.last_context_tokens ?? null,
        context_window:
          rs?.context_window ??
          (job.longContext
            ? job.isOfficialAuth
              ? OFFICIAL_LONG_CONTEXT_WINDOW
              : LONG_CONTEXT_WINDOW
            : DEFAULT_CONTEXT_WINDOW),
        context_used_pct: rs?.context_used_pct ?? null,
        turn_output_tokens: turnOut,
        turn_reasoning_tokens: turnReason,
      },
      warnings: job.warnings || [],
      errors: job.errors || [],
      stderr_tail: job.exitCode && job.exitCode !== 0 ? truncateText(job.stderrTail, 1200) : '',
      log_path: job.logPath,
    };
  }

  shutdown() {
    for (const job of this.jobs.values()) {
      if (!job.done && job.child?.pid) {
        killProcessTree(job.child.pid);
      }
    }
  }
}

export {
  PLUGIN_VERSION,
  captureFsSnapshot,
  checkDangerousCommand,
  classifyStreamError,
  diffFsSnapshots,
  enrichCatalogModels,
  extractRolloutMetricsFromText,
  isCliAtLeast,
  isTransientTempPath,
  normalizeViewedImagePath,
  parseCliVersion,
  pathMatchesAny,
  patternsOverlap,
  validateTaskText,
};
