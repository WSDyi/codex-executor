#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { CodexRunner, PLUGIN_VERSION } from './codex-runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function resolveDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val && !val.includes('${PLUGIN_DATA}')) {
        return path.resolve(val);
      }
    }
  }
  if (process.env.PLUGIN_DATA && !process.env.PLUGIN_DATA.includes('${PLUGIN_DATA}')) {
    return path.resolve(process.env.PLUGIN_DATA);
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'codex-executor');
}

const DATA_DIR = resolveDataDir();
fs.mkdirSync(DATA_DIR, { recursive: true });

const runner = new CodexRunner({
  pluginRoot: PLUGIN_ROOT,
  dataDir: DATA_DIR,
});

const PROFILE_ENUM = [
  'fast',
  'worker',
  'balanced',
  'logic',
  'default',
  'heavy',
  'deep',
  'xhigh',
  'max',
  'ultra',
  'persistent',
];
const EFFORT_ENUM = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const SANDBOX_ENUM = ['workspace-write', 'danger-full-access', 'read-only'];
const WEB_SEARCH_ENUM = ['disabled', 'cached', 'indexed', 'live'];
const IMAGE_DETAIL_ENUM = ['auto', 'low', 'high', 'original'];
const VERBOSITY_ENUM = ['low', 'medium', 'high'];
const ENRICH_CATALOG_SCHEMA = {
  oneOf: [{ type: 'string', enum: ['auto'] }, { type: 'boolean' }],
  default: 'auto',
  description:
    '"auto" (default) uses native server metadata on Official OpenAI accounts (preserving persistent mode, priority Fast tier, image_generation, and live rate limits) and applies the enriched catalog overlay on custom providers. Pass true/false to override explicitly.',
};

const MULTIMODAL_PROPS = {
  images: {
    type: 'array',
    items: { type: 'string' },
    description: 'Local image file paths attached directly to the prompt (PNG/JPEG/WebP/GIF).',
  },
  image_detail: {
    type: 'string',
    enum: IMAGE_DETAIL_ENUM,
    default: 'auto',
    description:
      'Vision detail level for attached images ("auto", "low", "high", or lossless "original"). Non-auto values automatically use the multimodal app-server transport.',
  },
  audios: {
    type: 'array',
    items: { type: 'string' },
    description:
      'Local audio file paths (.wav/.mp3 native; .m4a/.ogg/.flac/.aac/.opus/.webm auto-transcoded via ffmpeg) passed natively via localAudio on gpt-6.3-astra.',
  },
  videos: {
    type: 'array',
    items: { type: 'string' },
    description:
      'Local video file paths (.mp4/.mov/.webm/.mkv/.avi). Extracts evenly spaced timestamped keyframes + audio track via ffmpeg and feeds both natively to gpt-6.3-astra.',
  },
  video_max_frames: {
    type: 'integer',
    minimum: 1,
    maximum: 16,
    default: 8,
    description: 'Maximum evenly spaced keyframes extracted per attached video (default 8).',
  },
};

const TOOLS = [
  {
    name: 'codex_exec',
    description:
      'Execute a scoped, guarded engineering, visual/UI, multimodal, or long-horizon persistent Work Order on Codex CLI (default model="gpt-6.3-astra", reasoning_effort="medium"). Enforces real-time destructive command blocking, file-scope whitelist/blacklist verification (allowed_paths/forbidden_paths/ignore_paths with safe auto-revert), spin-loop breaking, native apply_patch + view_image, native audio/video/original-image multimodal input, opt-in web_search/long_context/image_generation, persistent workspace cache lanes, Official Account native passthrough with live quota_status, and 2-field {"ok","err"} JSON ACK.',
    inputSchema: {
      type: 'object',
      required: ['task', 'cwd'],
      properties: {
        task: {
          type: 'string',
          description:
            'Imperative Work Order specifying exact objective, target files, specifications (including exact UI copy when building interfaces), constraints, and verification commands.',
        },
        cwd: {
          type: 'string',
          description: 'Absolute path to the target workspace directory.',
        },
        allowed_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Strict file or directory write whitelist relative to cwd (supports prefixes like "src/" and globs like "tests/*.test.ts"). Any mutation outside allowed_paths triggers a guard violation and optional auto-revert.',
        },
        forbidden_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Read-only / no-write list of relative files, directories, or globs. Codex may read these files as inputs, but must never modify or delete them.',
        },
        ignore_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Relative files, directories, or globs ignored during post-run scope auditing (e.g. external runtime logs or daemon state files like "logs/*.log", "state/state.json").',
        },
        strict_guard: {
          type: 'boolean',
          default: true,
          description:
            'Enable real-time destructive command blocking, live scope watchdog, max_commands cap, and spin-loop breaker (default true).',
        },
        allow_destructive: {
          type: 'boolean',
          default: false,
          description: 'Explicitly allow destructive git/filesystem commands (default false).',
        },
        auto_revert_violations: {
          type: 'boolean',
          description:
            'Automatically revert unauthorized file mutations in Git repositories and delete verified newly created unauthorized files (defaults to true when allowed_paths or forbidden_paths is provided).',
        },
        kill_on_scope_violation: {
          type: 'boolean',
          description:
            'Immediately terminate the worker if a live file_change event violates allowed_paths or forbidden_paths (defaults to true when strict_guard and scope paths are set).',
        },
        max_commands: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          default: 120,
          description:
            'Soft shell command budget per work order (default 120; automatically 300 in persistent mode, up to 1000). Reaching the budget stops cleanly with status="budget_reached" while preserving the hot cache lane for continuation.',
        },
        max_files_changed: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Optional hard cap on the number of distinct files allowed to change.',
        },
        profile: {
          type: 'string',
          enum: PROFILE_ENUM,
          default: 'balanced',
          description:
            'Reasoning effort preset: balanced/logic=medium (default), fast/worker=low, heavy/deep=high, xhigh=xhigh, max=max, ultra=ultra, persistent=persistent (Official Account long-horizon autonomous mode; always pair with async=true and strict allowed_paths).',
        },
        reasoning_effort: {
          type: 'string',
          enum: EFFORT_ENUM,
          description:
            'Explicit reasoning_effort override ("low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent"; defaults to "medium" on gpt-6.3-astra).',
        },
        model: {
          type: 'string',
          default: 'gpt-6.3-astra',
          description: 'Codex model slug. Defaults to "gpt-6.3-astra".',
        },
        web_search: {
          type: 'string',
          enum: WEB_SEARCH_ENUM,
          default: 'disabled',
          description:
            'Native web_search mode: "disabled" (default, cuts cold input tokens ~50%), "cached", "indexed", or "live".',
        },
        long_context: {
          type: 'boolean',
          default: false,
          description:
            'Opt-in extended context window (872k on Official OpenAI accounts, 1.05M on custom providers). Keep false (default, 272k window) unless needed.',
        },
        model_verbosity: {
          type: 'string',
          enum: VERBOSITY_ENUM,
          default: 'low',
          description: 'Model output verbosity ("low" default for minimal token overhead).',
        },
        service_tier: {
          type: 'string',
          description:
            'Optional explicit Codex service_tier override. Omit for standard speed; pass "priority" (or alias "fast" on Official accounts) when faster latency is explicitly requested.',
        },
        lane: {
          type: 'string',
          default: 'default',
          description: 'Named cache lane within cwd. Keep "default" sequentially; use distinct names for parallel workers.',
        },
        session_mode: {
          type: 'string',
          enum: ['auto', 'fresh'],
          default: 'auto',
          description: '"auto" (default) reuses the warm thread for identical prefix settings; "fresh" starts a new thread.',
        },
        fresh_session: {
          type: 'boolean',
          default: false,
          description: 'Shortcut for session_mode="fresh".',
        },
        sandbox: {
          type: 'string',
          enum: SANDBOX_ENUM,
          default: 'workspace-write',
        },
        writable_dirs: {
          type: 'array',
          items: { type: 'string' },
        },
        ...MULTIMODAL_PROPS,
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 28800,
          default: 900,
          description:
            'Hard execution timeout in seconds (default 900; automatically 3600 in persistent mode, up to 28800 / 8h). Use async=true for jobs expected to exceed 180s.',
        },
        async: {
          type: 'boolean',
          default: false,
          description:
            'Return job handle immediately and run in background (recommended for persistent mode and heavy tasks >3 min to avoid MCP RPC timeout).',
        },
        auto_rotate_tokens: {
          type: 'integer',
          minimum: 32000,
          maximum: 950000,
          default: 185000,
        },
        lean_mode: {
          type: 'boolean',
          default: true,
        },
        enable_image_generation: {
          type: 'boolean',
          default: false,
          description:
            'Opt-in native Codex image_generation tool when supported by the active account/provider (supported natively on Official accounts; default false).',
        },
        enable_subagents: {
          type: 'boolean',
          default: false,
          description:
            'Opt-in Codex multi_agent_v2 subagents inside a worker turn (default false in lean_mode to keep prompt prefix lean and control in Antigravity).',
        },
        enrich_model_catalog: ENRICH_CATALOG_SCHEMA,
        use_silent_worker_prompt: {
          type: 'boolean',
          default: true,
        },
        enforce_structured_output: {
          type: 'boolean',
          default: true,
        },
      },
    },
  },
  {
    name: 'codex_batch_exec',
    description:
      'Execute up to 6 independent Codex work orders in parallel on separate cache lanes. Enforces strictly disjoint allowed_paths for write tasks sharing a workspace, isolates concurrent sibling edits in Git/filesystem snapshots, runs all runtime guardrails on each worker, supports async=true non-blocking launch for heavy (>3 min) or persistent batches, and returns consolidated ground-truth reports.',
    inputSchema: {
      type: 'object',
      required: ['tasks'],
      properties: {
        cwd: {
          type: 'string',
          description: 'Default workspace directory for tasks that omit cwd.',
        },
        async: {
          type: 'boolean',
          default: false,
          description:
            'When true, validates disjoint paths upfront, spawns all batch jobs in background immediately, and returns { batch_id, status: "running", total, jobs } for polling via codex_job_status. Recommended for heavy batches >3 min.',
        },
        max_concurrency: {
          type: 'integer',
          minimum: 1,
          maximum: 4,
          default: 3,
          description: 'Maximum concurrent Codex workers in synchronous mode (1-4, default 3).',
        },
        model: { type: 'string', default: 'gpt-6.3-astra' },
        profile: { type: 'string', enum: PROFILE_ENUM, default: 'balanced' },
        reasoning_effort: { type: 'string', enum: EFFORT_ENUM },
        service_tier: { type: 'string' },
        sandbox: { type: 'string', enum: SANDBOX_ENUM, default: 'workspace-write' },
        web_search: { type: 'string', enum: WEB_SEARCH_ENUM, default: 'disabled' },
        long_context: { type: 'boolean', default: false },
        enable_image_generation: { type: 'boolean', default: false },
        enable_subagents: { type: 'boolean', default: false },
        ignore_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Default relative paths/globs ignored during post-run scope auditing across tasks.',
        },
        image_detail: { type: 'string', enum: IMAGE_DETAIL_ENUM, default: 'auto' },
        video_max_frames: { type: 'integer', minimum: 1, maximum: 16, default: 8 },
        strict_guard: { type: 'boolean', default: true },
        auto_revert_violations: { type: 'boolean', default: true },
        session_mode: { type: 'string', enum: ['auto', 'fresh'], default: 'auto' },
        timeout_sec: { type: 'integer', minimum: 15, maximum: 28800, default: 900 },
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            required: ['task'],
            properties: {
              id: { type: 'string', description: 'Logical task label (e.g. "api-module").' },
              lane: { type: 'string', description: 'Unique cache lane name (auto-assigned if omitted).' },
              cwd: { type: 'string', description: 'Override workspace directory for this task.' },
              task: { type: 'string', description: 'Concrete imperative Work Order.' },
              allowed_paths: {
                type: 'array',
                items: { type: 'string' },
                description: 'Required disjoint whitelist when multiple write tasks share one cwd.',
              },
              forbidden_paths: { type: 'array', items: { type: 'string' } },
              ignore_paths: { type: 'array', items: { type: 'string' } },
              model: { type: 'string' },
              profile: { type: 'string', enum: PROFILE_ENUM },
              reasoning_effort: { type: 'string', enum: EFFORT_ENUM },
              service_tier: { type: 'string' },
              sandbox: { type: 'string', enum: SANDBOX_ENUM },
              web_search: { type: 'string', enum: WEB_SEARCH_ENUM },
              long_context: { type: 'boolean' },
              enable_image_generation: { type: 'boolean' },
              enable_subagents: { type: 'boolean' },
              ...MULTIMODAL_PROPS,
              timeout_sec: { type: 'integer', minimum: 15, maximum: 28800 },
              max_commands: { type: 'integer', minimum: 1, maximum: 1000 },
              max_files_changed: { type: 'integer', minimum: 1, maximum: 500 },
            },
          },
        },
      },
    },
  },
  {
    name: 'codex_resume',
    description:
      'Send a guarded follow-up or fix directive to an existing thread_id while preserving cache-identical flags, multimodal support, and runtime guardrails.',
    inputSchema: {
      type: 'object',
      required: ['thread_id', 'instruction'],
      properties: {
        thread_id: { type: 'string' },
        instruction: { type: 'string' },
        cwd: { type: 'string' },
        allowed_paths: { type: 'array', items: { type: 'string' } },
        forbidden_paths: { type: 'array', items: { type: 'string' } },
        ignore_paths: { type: 'array', items: { type: 'string' } },
        strict_guard: { type: 'boolean', default: true },
        allow_destructive: { type: 'boolean', default: false },
        auto_revert_violations: { type: 'boolean' },
        kill_on_scope_violation: { type: 'boolean' },
        max_commands: { type: 'integer', minimum: 1, maximum: 1000, default: 120 },
        max_files_changed: { type: 'integer', minimum: 1, maximum: 500 },
        profile: { type: 'string', enum: PROFILE_ENUM },
        reasoning_effort: { type: 'string', enum: EFFORT_ENUM },
        service_tier: { type: 'string' },
        model: { type: 'string', default: 'gpt-6.3-astra' },
        sandbox: { type: 'string', enum: SANDBOX_ENUM },
        web_search: { type: 'string', enum: WEB_SEARCH_ENUM },
        long_context: { type: 'boolean' },
        model_verbosity: { type: 'string', enum: VERBOSITY_ENUM },
        ...MULTIMODAL_PROPS,
        timeout_sec: { type: 'integer', minimum: 15, maximum: 28800, default: 900 },
        async: { type: 'boolean', default: false },
        lean_mode: { type: 'boolean', default: true },
        enable_image_generation: { type: 'boolean', default: false },
        enable_subagents: { type: 'boolean', default: false },
        enrich_model_catalog: ENRICH_CATALOG_SCHEMA,
        use_silent_worker_prompt: { type: 'boolean', default: true },
        enforce_structured_output: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'codex_fork',
    description:
      'Fork an existing warm thread (by thread_id or source_lane in cwd) into a new independent thread carrying the same warm KV cache prefix without mutating the source lane. Ideal for speculative branches, parallel reviews, or read-only audits off an active lane.',
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        thread_id: {
          type: 'string',
          description: 'Existing Codex thread_id to fork from. Optional if source_lane + cwd are provided.',
        },
        source_lane: {
          type: 'string',
          description: 'Existing warm cache lane name in cwd to fork from when thread_id is omitted.',
        },
        target_lane: {
          type: 'string',
          description: 'Optional new cache lane name to store the forked thread under for future reuse.',
        },
        task: {
          type: 'string',
          description: 'Imperative Work Order to execute on the newly forked thread.',
        },
        cwd: { type: 'string', description: 'Target workspace directory (inherited from source thread/lane if omitted).' },
        allowed_paths: { type: 'array', items: { type: 'string' } },
        forbidden_paths: { type: 'array', items: { type: 'string' } },
        ignore_paths: { type: 'array', items: { type: 'string' } },
        strict_guard: { type: 'boolean', default: true },
        allow_destructive: { type: 'boolean', default: false },
        auto_revert_violations: { type: 'boolean' },
        kill_on_scope_violation: { type: 'boolean' },
        max_commands: { type: 'integer', minimum: 1, maximum: 1000, default: 120 },
        max_files_changed: { type: 'integer', minimum: 1, maximum: 500 },
        profile: { type: 'string', enum: PROFILE_ENUM },
        reasoning_effort: { type: 'string', enum: EFFORT_ENUM },
        service_tier: { type: 'string' },
        model: { type: 'string' },
        sandbox: { type: 'string', enum: SANDBOX_ENUM },
        web_search: { type: 'string', enum: WEB_SEARCH_ENUM },
        long_context: { type: 'boolean' },
        model_verbosity: { type: 'string', enum: VERBOSITY_ENUM },
        ...MULTIMODAL_PROPS,
        timeout_sec: { type: 'integer', minimum: 15, maximum: 28800, default: 900 },
        async: { type: 'boolean', default: false },
        lean_mode: { type: 'boolean', default: true },
        enable_image_generation: { type: 'boolean', default: false },
        enable_subagents: { type: 'boolean', default: false },
        enrich_model_catalog: ENRICH_CATALOG_SCHEMA,
        use_silent_worker_prompt: { type: 'boolean', default: true },
        enforce_structured_output: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'codex_job_status',
    description:
      'Inspect live progress (active command, live_progress elapsed/idle seconds, recent commands, live context fill % & quota_status) or final ground-truth report, guard_audit, observed_evidence (files, commands, tool_calls, images_viewed, images_generated, web_searches), quota_status, and cache_metrics for a job. Omit job_id to list recent jobs. Supports wait_sec (0-60).',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        wait_sec: { type: 'integer', minimum: 0, maximum: 60, default: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 15 },
      },
    },
  },
  {
    name: 'codex_job_cancel',
    description: 'Immediately terminate a stuck, looping, or off-track Codex worker process tree.',
    inputSchema: {
      type: 'object',
      required: ['job_id'],
      properties: {
        job_id: { type: 'string' },
      },
    },
  },
  {
    name: 'codex_cache_manage',
    description:
      'Inspect, reset, or prune persistent workspace cache lanes (thread_id, context fill %, last-call cache hit %, idle age, busy state).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'reset', 'prune'], default: 'status' },
        cwd: { type: 'string' },
        lane: { type: 'string' },
        max_idle_minutes: { type: 'integer', minimum: 1, maximum: 1440 },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 15,
          description: 'Maximum lanes to return for action="status" (default 15).',
        },
        include_expired: {
          type: 'boolean',
          default: false,
          description: 'When true, include retained lanes past lane_idle_minutes in status output.',
        },
      },
    },
  },
  {
    name: 'codex_health',
    description:
      'Verify Codex binary discovery, CLI version & native 0.180+ flag readiness, auth mode (official vs custom_provider), stale models_cache warnings, live quota_status (5h/7d windows), native capabilities (persistent mode, priority fast tier, image_generation, async batch, live progress telemetry, multimodal ffmpeg/audio/video), guardrail defaults, active cache lanes, and recent jobs.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

function sendMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  sendMessage({ jsonrpc: '2.0', id, error });
}

function sendProgress(progressToken, progress, message) {
  if (progressToken === undefined || progressToken === null) return;
  sendMessage({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { progressToken, progress, message },
  });
}

function findThreadMeta(threadId) {
  for (const lane of runner.lanes.values()) {
    if (lane.thread_id === threadId) {
      return {
        cwd: lane.cwd,
        model: lane.model,
        reasoning_effort: lane.reasoning_effort,
        service_tier: lane.service_tier,
        enable_subagents: lane.enable_subagents,
        sandbox: lane.sandbox,
        web_search: lane.web_search,
        long_context: lane.long_context,
      };
    }
  }
  for (const job of runner.jobs.values()) {
    const tid = job.threadId || job.persistedReport?.thread_id;
    if (tid === threadId) {
      return {
        cwd: job.cwd || job.persistedReport?.cwd,
        model: job.model || job.persistedReport?.model,
        reasoning_effort: job.reasoningEffort || job.persistedReport?.reasoning_effort,
        service_tier: job.serviceTier || job.persistedReport?.cache_metrics?.service_tier,
        enable_subagents: job.enableSubagents,
        sandbox: job.sandbox || job.persistedReport?.sandbox,
        web_search: job.webSearch || job.persistedReport?.cache_metrics?.web_search,
        long_context: job.longContext ?? job.persistedReport?.cache_metrics?.long_context,
      };
    }
  }
  return null;
}

async function handleToolCall(params) {
  const name = params?.name;
  const args = params?.arguments || {};
  const progressToken = params?._meta?.progressToken;

  const progressCb =
    progressToken !== undefined && progressToken !== null
      ? (step, msg) => sendProgress(progressToken, step, msg)
      : undefined;

  let output;
  switch (name) {
    case 'codex_health': {
      output = runner.checkHealth();
      break;
    }
    case 'codex_cache_manage': {
      output = runner.manageCache({
        action: args.action || 'status',
        cwd: args.cwd || null,
        lane: args.lane || null,
        max_idle_minutes: args.max_idle_minutes,
        limit: args.limit,
        include_expired: Boolean(args.include_expired),
      });
      break;
    }
    case 'codex_batch_exec': {
      output = await runner.runBatch(args, progressCb);
      break;
    }
    case 'codex_exec': {
      output = await runner.runTask(
        {
          mode: 'exec',
          task: args.task ?? args.instruction ?? args.prompt,
          cwd: args.cwd,
          model: args.model,
          profile: args.profile,
          reasoning_effort: args.reasoning_effort,
          service_tier: args.service_tier,
          web_search: args.web_search,
          long_context: args.long_context,
          model_verbosity: args.model_verbosity,
          enable_image_generation: args.enable_image_generation,
          enable_subagents: args.enable_subagents,
          enrich_model_catalog: args.enrich_model_catalog,
          lane: args.lane,
          session_mode: args.session_mode,
          fresh_session: args.fresh_session,
          sandbox: args.sandbox,
          writable_dirs: args.writable_dirs,
          images: args.images,
          image_detail: args.image_detail,
          audios: args.audios,
          videos: args.videos,
          video_max_frames: args.video_max_frames,
          timeout_sec: args.timeout_sec,
          async: args.async,
          auto_rotate_tokens: args.auto_rotate_tokens,
          lean_mode: args.lean_mode,
          use_silent_worker_prompt: args.use_silent_worker_prompt,
          enforce_structured_output: args.enforce_structured_output,
          strict_guard: args.strict_guard,
          allow_destructive: args.allow_destructive,
          allowed_paths: args.allowed_paths,
          forbidden_paths: args.forbidden_paths,
          ignore_paths: args.ignore_paths,
          auto_revert_violations: args.auto_revert_violations,
          kill_on_scope_violation: args.kill_on_scope_violation,
          max_commands: args.max_commands,
          max_files_changed: args.max_files_changed,
        },
        progressCb
      );
      break;
    }
    case 'codex_resume': {
      const meta = findThreadMeta(args.thread_id);
      output = await runner.runTask(
        {
          mode: 'resume',
          thread_id: args.thread_id,
          task: args.instruction ?? args.task ?? args.prompt,
          cwd: args.cwd || meta?.cwd || process.cwd(),
          model: args.model || meta?.model,
          profile: args.profile,
          reasoning_effort:
            args.reasoning_effort || (args.profile ? undefined : meta?.reasoning_effort),
          service_tier: args.service_tier ?? meta?.service_tier,
          sandbox: args.sandbox || meta?.sandbox || 'workspace-write',
          web_search: args.web_search || meta?.web_search,
          long_context: args.long_context ?? meta?.long_context,
          model_verbosity: args.model_verbosity,
          enable_image_generation: args.enable_image_generation,
          enable_subagents: args.enable_subagents ?? meta?.enable_subagents,
          enrich_model_catalog: args.enrich_model_catalog,
          images: args.images,
          image_detail: args.image_detail,
          audios: args.audios,
          videos: args.videos,
          video_max_frames: args.video_max_frames,
          timeout_sec: args.timeout_sec,
          async: args.async,
          lean_mode: args.lean_mode,
          use_silent_worker_prompt: args.use_silent_worker_prompt,
          enforce_structured_output: args.enforce_structured_output,
          strict_guard: args.strict_guard,
          allow_destructive: args.allow_destructive,
          allowed_paths: args.allowed_paths,
          forbidden_paths: args.forbidden_paths,
          ignore_paths: args.ignore_paths,
          auto_revert_violations: args.auto_revert_violations,
          kill_on_scope_violation: args.kill_on_scope_violation,
          max_commands: args.max_commands,
          max_files_changed: args.max_files_changed,
        },
        progressCb
      );
      break;
    }
    case 'codex_fork': {
      let sourceThreadId = args.thread_id || null;
      let laneRec = null;
      if (!sourceThreadId && args.source_lane) {
        if (!args.cwd) {
          throw new Error('cwd is required when forking by source_lane.');
        }
        laneRec = runner.findLaneRecord(args.cwd, args.source_lane);
        if (!laneRec?.thread_id) {
          throw new Error(`No warm cached thread found for source_lane "${args.source_lane}" in ${args.cwd}.`);
        }
        sourceThreadId = laneRec.thread_id;
      }
      const meta = sourceThreadId ? findThreadMeta(sourceThreadId) || laneRec : null;
      output = await runner.runTask(
        {
          mode: 'fork',
          thread_id: sourceThreadId,
          target_lane: args.target_lane || null,
          lane: args.target_lane || 'fork',
          task: args.task ?? args.instruction ?? args.prompt,
          cwd: args.cwd || meta?.cwd || process.cwd(),
          model: args.model || meta?.model,
          profile: args.profile,
          reasoning_effort:
            args.reasoning_effort || (args.profile ? undefined : meta?.reasoning_effort),
          service_tier: args.service_tier ?? meta?.service_tier,
          sandbox: args.sandbox || meta?.sandbox || 'workspace-write',
          web_search: args.web_search || meta?.web_search,
          long_context: args.long_context ?? meta?.long_context,
          model_verbosity: args.model_verbosity,
          enable_image_generation: args.enable_image_generation,
          enable_subagents: args.enable_subagents ?? meta?.enable_subagents,
          enrich_model_catalog: args.enrich_model_catalog,
          images: args.images,
          image_detail: args.image_detail,
          audios: args.audios,
          videos: args.videos,
          video_max_frames: args.video_max_frames,
          timeout_sec: args.timeout_sec,
          async: args.async,
          lean_mode: args.lean_mode,
          use_silent_worker_prompt: args.use_silent_worker_prompt,
          enforce_structured_output: args.enforce_structured_output,
          strict_guard: args.strict_guard,
          allow_destructive: args.allow_destructive,
          allowed_paths: args.allowed_paths,
          forbidden_paths: args.forbidden_paths,
          ignore_paths: args.ignore_paths,
          auto_revert_violations: args.auto_revert_violations,
          kill_on_scope_violation: args.kill_on_scope_violation,
          max_commands: args.max_commands,
          max_files_changed: args.max_files_changed,
        },
        progressCb
      );
      break;
    }
    case 'codex_job_status': {
      if (!args.job_id) {
        output = { jobs: runner.listJobs(args.limit || 15) };
      } else {
        const waitSec = Math.min(Math.max(Number(args.wait_sec) || 0, 0), 60);
        output = await runner.waitForJob(args.job_id, waitSec);
      }
      break;
    }
    case 'codex_job_cancel': {
      output = runner.cancelJob(args.job_id);
      break;
    }
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { rpcCode: -32602 });
  }

  const isErr = Boolean(
    output &&
      (output.status === 'failed' ||
        output.status === 'timed_out' ||
        output.status === 'guard_blocked' ||
        output.status === 'budget_reached' ||
        output.ok === false ||
        output.guard_audit?.passed === false)
  );

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(output, null, 2),
      },
    ],
    isError: isErr,
  };
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize': {
        const clientProto =
          typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
        sendResult(id, {
          protocolVersion: clientProto,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'codex-worker',
            version: PLUGIN_VERSION,
          },
          instructions:
            'Guarded Codex CLI execution worker (default gpt-6.3-astra, reasoning_effort=medium). Supports Official OpenAI accounts natively (persistent mode, priority fast tier, native image_generation, live quota_status) as well as custom providers, UI/visual craft with view_image self-inspection, native multimodal inputs (images/audios/videos), cache-preserving codex_fork, async parallel codex_batch_exec, and opt-in web_search/long_context. Keep all user-facing prose and copywriting in Antigravity, provide allowed_paths/forbidden_paths/ignore_paths on write orders, and audit guard_audit, observed_evidence, and quota_status.',
        });
        return;
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
      case 'initialized':
        return;
      case 'ping': {
        if (!isNotification) sendResult(id, {});
        return;
      }
      case 'tools/list': {
        sendResult(id, { tools: TOOLS });
        return;
      }
      case 'tools/call': {
        try {
          const result = await handleToolCall(params);
          sendResult(id, result);
        } catch (err) {
          if (err && typeof err.rpcCode === 'number') {
            sendError(id, err.rpcCode, err.message);
          } else {
            sendResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ error: err?.message || String(err) }, null, 2),
                },
              ],
              isError: true,
            });
          }
        }
        return;
      }
      default: {
        if (!isNotification) {
          sendError(id, -32601, `Method not found: ${method}`);
        }
      }
    }
  } catch (err) {
    if (!isNotification) {
      sendError(id, -32603, err?.message || String(err));
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err.message}`);
    return;
  }
  handleRequest(parsed).catch((err) => {
    process.stderr.write(`[codex-worker] unhandled error: ${err?.stack || err}\n`);
  });
});

function onExit() {
  runner.shutdown();
  process.exit(0);
}

rl.on('close', onExit);
process.on('SIGINT', onExit);
process.on('SIGTERM', onExit);
