#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { CodexRunner } from './codex-runner.mjs';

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

const TOOLS = [
  {
    name: 'codex_exec',
    description:
      'Execute a scoped, guarded coding or shell Work Order on Codex CLI (default model="gpt-6.2-sol", reasoning_effort="max"). Enforces real-time destructive command blocking, file-scope whitelist/blacklist verification (allowed_paths/forbidden_paths with auto-revert), spin-loop circuit breaking, lean prefix stripping, persistent workspace cache lanes, and 2-field {"ok","err"} JSON ACK.',
    inputSchema: {
      type: 'object',
      required: ['task', 'cwd'],
      properties: {
        task: {
          type: 'string',
          description:
            'Imperative Work Order specifying exact objective, target files, specifications, constraints, and verification commands.',
        },
        cwd: {
          type: 'string',
          description: 'Absolute path to the target workspace directory.',
        },
        allowed_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Strict file or directory whitelist relative to cwd (supports prefixes like "src/" and globs like "tests/*.test.ts"). Any mutation outside allowed_paths triggers a guard violation and optional auto-revert.',
        },
        forbidden_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Blacklist of relative files, directories, or globs Codex must never modify.',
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
            'Automatically revert unauthorized file mutations in Git repositories and delete unauthorized newly created files (defaults to true when allowed_paths or forbidden_paths is provided).',
        },
        kill_on_scope_violation: {
          type: 'boolean',
          description:
            'Immediately terminate the worker if a live file_change event violates allowed_paths or forbidden_paths (defaults to true when strict_guard and scope paths are set).',
        },
        max_commands: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          default: 80,
          description: 'Maximum shell commands allowed in a single work order before terminating.',
        },
        max_files_changed: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Optional hard cap on the number of distinct files allowed to change.',
        },
        profile: {
          type: 'string',
          enum: ['max', 'heavy', 'logic', 'worker', 'fast'],
          default: 'max',
          description:
            'Reasoning effort preset: max=max (default), heavy=high, logic=medium, worker/fast=low.',
        },
        reasoning_effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max'],
          description: 'Explicit reasoning_effort override (defaults to "max").',
        },
        model: {
          type: 'string',
          default: 'gpt-6.2-sol',
          description: 'Codex model slug. Defaults to "gpt-6.2-sol".',
        },
        service_tier: {
          type: 'string',
          description: 'Optional explicit Codex service_tier override.',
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
          description: '"auto" (default) reuses the warm thread for (cwd, lane, model, effort, sandbox); "fresh" starts a new thread.',
        },
        fresh_session: {
          type: 'boolean',
          default: false,
          description: 'Shortcut for session_mode="fresh".',
        },
        sandbox: {
          type: 'string',
          enum: ['workspace-write', 'danger-full-access', 'read-only'],
          default: 'workspace-write',
        },
        writable_dirs: {
          type: 'array',
          items: { type: 'string' },
        },
        images: {
          type: 'array',
          items: { type: 'string' },
        },
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 3600,
          default: 900,
        },
        async: {
          type: 'boolean',
          default: false,
        },
        auto_rotate_tokens: {
          type: 'integer',
          minimum: 32000,
          maximum: 235000,
          default: 175000,
        },
        lean_mode: {
          type: 'boolean',
          default: true,
        },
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
      'Execute up to 6 independent Codex work orders in parallel on separate cache lanes. Enforces strictly disjoint allowed_paths for write tasks sharing a workspace, isolates concurrent sibling edits in Git, runs all runtime guardrails on each worker, and returns consolidated ground-truth reports.',
    inputSchema: {
      type: 'object',
      required: ['tasks'],
      properties: {
        cwd: {
          type: 'string',
          description: 'Default workspace directory for tasks that omit cwd.',
        },
        max_concurrency: {
          type: 'integer',
          minimum: 1,
          maximum: 4,
          default: 3,
          description: 'Maximum concurrent Codex workers (1-4, default 3).',
        },
        profile: {
          type: 'string',
          enum: ['max', 'heavy', 'logic', 'worker', 'fast'],
          default: 'max',
        },
        reasoning_effort: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
        sandbox: {
          type: 'string',
          enum: ['workspace-write', 'danger-full-access', 'read-only'],
          default: 'workspace-write',
        },
        strict_guard: {
          type: 'boolean',
          default: true,
        },
        auto_revert_violations: {
          type: 'boolean',
          default: true,
        },
        session_mode: {
          type: 'string',
          enum: ['auto', 'fresh'],
          default: 'auto',
        },
        timeout_sec: {
          type: 'integer',
          minimum: 15,
          maximum: 3600,
          default: 900,
        },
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
              forbidden_paths: {
                type: 'array',
                items: { type: 'string' },
              },
              profile: { type: 'string', enum: ['max', 'heavy', 'logic', 'worker', 'fast'] },
              reasoning_effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
              sandbox: { type: 'string', enum: ['workspace-write', 'danger-full-access', 'read-only'] },
              timeout_sec: { type: 'integer', minimum: 15, maximum: 3600 },
              max_commands: { type: 'integer', minimum: 1, maximum: 500 },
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
      'Send a guarded follow-up or fix directive to an existing thread_id while preserving cache-identical flags and runtime guardrails.',
    inputSchema: {
      type: 'object',
      required: ['thread_id', 'instruction'],
      properties: {
        thread_id: { type: 'string' },
        instruction: { type: 'string' },
        cwd: { type: 'string' },
        allowed_paths: { type: 'array', items: { type: 'string' } },
        forbidden_paths: { type: 'array', items: { type: 'string' } },
        strict_guard: { type: 'boolean', default: true },
        allow_destructive: { type: 'boolean', default: false },
        auto_revert_violations: { type: 'boolean' },
        kill_on_scope_violation: { type: 'boolean' },
        max_commands: { type: 'integer', minimum: 1, maximum: 500, default: 80 },
        max_files_changed: { type: 'integer', minimum: 1, maximum: 500 },
        profile: { type: 'string', enum: ['max', 'heavy', 'logic', 'worker', 'fast'] },
        reasoning_effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
        model: { type: 'string', default: 'gpt-6.2-sol' },
        sandbox: { type: 'string', enum: ['workspace-write', 'danger-full-access', 'read-only'] },
        images: { type: 'array', items: { type: 'string' } },
        timeout_sec: { type: 'integer', minimum: 15, maximum: 3600, default: 900 },
        async: { type: 'boolean', default: false },
        lean_mode: { type: 'boolean', default: true },
        use_silent_worker_prompt: { type: 'boolean', default: true },
        enforce_structured_output: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'codex_job_status',
    description:
      'Inspect live progress (active command, commands executed) or final ground-truth report, guard_audit, and cache_metrics for a job. Omit job_id to list recent jobs. Supports wait_sec (0-60).',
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
      },
    },
  },
  {
    name: 'codex_health',
    description:
      'Verify Codex binary discovery, CLI version, model catalog readiness, runtime guardrail defaults, active cache lanes, and recent jobs.',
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
        sandbox: lane.sandbox,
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
        sandbox: job.sandbox || job.persistedReport?.sandbox,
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
          task: args.task,
          cwd: args.cwd,
          model: args.model,
          profile: args.profile,
          reasoning_effort: args.reasoning_effort,
          service_tier: args.service_tier,
          lane: args.lane,
          session_mode: args.session_mode,
          fresh_session: args.fresh_session,
          sandbox: args.sandbox,
          writable_dirs: args.writable_dirs,
          images: args.images,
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
          task: args.instruction,
          cwd: args.cwd || meta?.cwd || process.cwd(),
          model: args.model || meta?.model,
          profile: args.profile,
          reasoning_effort:
            args.reasoning_effort || (args.profile ? undefined : meta?.reasoning_effort),
          sandbox: args.sandbox || meta?.sandbox || 'workspace-write',
          images: args.images,
          timeout_sec: args.timeout_sec,
          async: args.async,
          lean_mode: args.lean_mode,
          use_silent_worker_prompt: args.use_silent_worker_prompt,
          enforce_structured_output: args.enforce_structured_output,
          strict_guard: args.strict_guard,
          allow_destructive: args.allow_destructive,
          allowed_paths: args.allowed_paths,
          forbidden_paths: args.forbidden_paths,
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
            version: '1.0.0',
          },
          instructions:
            'Guarded Codex CLI execution worker (default gpt-6.2-sol, reasoning_effort=max). Provide allowed_paths/forbidden_paths on write orders, audit guard_audit and observed_evidence, reuse workspace cache lanes, and use codex_batch_exec for disjoint parallel tasks.',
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
