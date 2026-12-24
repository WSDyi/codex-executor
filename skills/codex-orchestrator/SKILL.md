---
name: codex-orchestrator
description: >-
  Orchestration playbook for driving Codex CLI (gpt-6.3-astra, default reasoning_effort=medium)
  as a strictly guarded, multimodal, high-cache, minimal-output execution engine via the
  codex-worker MCP server. Covers Official OpenAI account native passthrough (persistent mode,
  priority fast tier, native image_generation, live quota_status), file-scope caging
  (allowed_paths/forbidden_paths/ignore_paths), UI/visual self-inspection (view_image), native
  image/audio/video inputs, codex_fork, opt-in web_search/long_context, workspace cache lanes,
  and sync/async parallel codex_batch_exec.
---

# Codex Orchestrator Playbook

Use this workflow when delegating engineering, UI/visual implementation, debugging, or multimodal execution work to `gpt-6.3-astra` through `codex-worker`.

## 1. Lock Specification, Copy & File Scope First

Before calling `codex_exec`, `codex_batch_exec`, or `codex_fork`:
1. Finalize architecture, module interfaces, and **all user-facing copy, labels, and documentation text** yourself in Antigravity (never ask Codex to author prose or marketing copy).
2. For UI/visual tasks, supply exact copy strings and structural goals while letting `gpt-6.3-astra` execute layout, styling, color harmony, spacing, SVG graphics, and screenshot self-checks via `view_image`.
3. Specify explicit **`allowed_paths`** (write whitelist, including render/screenshot directories such as `_build/renders/` or `preview.png`), **`forbidden_paths`** (read-only / no-write paths — Codex may read them as inputs/references, never modify or delete them), and **`ignore_paths`** for external runtime logs/state files (e.g. `logs/*.log`, `state/state.json`) that background daemons mutate during execution.
4. Keep `strict_guard: true` and `auto_revert_violations: true` (default when scope paths are provided).
5. On Windows under `workspace-write`, specify pure Python libraries (`openpyxl`, `pyxlsb`, `python-docx`, `python-pptx`, `libreoffice --headless`) rather than Office COM automation (`0x80070520` logon session restriction).

## 2. Choose the Right Reasoning Effort & Capabilities

- **Official Account vs. Custom Provider (`enrich_model_catalog: "auto"`, default)**:
  - On Official OpenAI accounts (`auth_mode: "official"` in `codex_health`), Codex Executor automatically passes through native server metadata (`~/.codex/models_cache.json`) without overriding `model_catalog_json`, preserving `persistent` mode, `priority` Fast tier, native `image_generation`, and live 5h/7d `quota_status`.
  - On custom providers (`auth_mode: "custom_provider"`), the cached enriched catalog overlay activates automatically.
- **Reasoning effort** (standard speed tier by default; pass `service_tier: "priority"` / `"fast"` only when explicitly requested on Official accounts):
  - `profile: "fast"` (`low`): routine scripts, bulk edits, pure multimodal extraction.
  - `profile: "balanced"` (`medium`, **default**): multi-file implementation, debugging, UI/visual craft + `view_image` self-inspection, and multimodal tasks.
  - `profile: "heavy"` (`high`): flagship UI polish, complex cross-module architecture, intricate concurrency or security bugs.
  - `reasoning_effort: "xhigh" | "max" | "ultra"`: reserve for exceptionally hard formal/algorithmic problems where longer latency and higher token/quota spend are justified.
  - `profile: "persistent"` (`reasoning_effort: "persistent"`, Official accounts): long-horizon autonomous execution with deeper verification, edge-case testing, and defect fixing. Automatically raises defaults to `timeout_sec: 3600` (max `28800`) and `max_commands: 300` (max `1000`), and injects a persistent scope lock so extra budget stays inside `allowed_paths`. **Always launch `persistent` with `async: true` and strict `allowed_paths`.**
- **Native multimodal inputs**:
  - `images`: local image paths; add `image_detail: "original"` for dense UI mockups, small text, or pixel-level visual inspection.
  - `audios`: local audio paths (`.wav`/`.mp3` native; `.m4a`/`.ogg`/`.flac`/`.aac`/`.opus`/`.webm` auto-transcoded via `ffmpeg`) passed natively via `localAudio`.
  - `videos`: local video paths (`.mp4`/`.mov`/`.webm`/`.mkv`/`.avi`) — automatically extracts up to `video_max_frames` (default 8) timestamped keyframes + audio track via `ffmpeg` and feeds both natively to `gpt-6.3-astra`.
- **Opt-in capabilities** (disabled by default to keep cold prefix lean at ~2.5k–3.5k tokens):
  - `web_search: "live"` (or `"cached"`): enable only when the task needs live documentation or web lookup.
  - `long_context: true`: opt-in extended context window (872K on Official accounts, 1.05M on custom providers) only when a single thread genuinely needs >272K tokens.
  - `enable_image_generation: true`: opt-in native Codex `image_generation` tool (natively supported on Official accounts; captured in `observed_evidence.images_generated`).
  - `enable_subagents: true`: opt-in Codex `multi_agent_v2` internal subagents (disabled by default in `lean_mode` so orchestration remains in Antigravity).

## 3. Write Imperative, Unambiguous Work Orders

```text
OBJECTIVE: <1 imperative sentence>
EXACT SPEC:
- <file 1>: <exact logic, signature, or visual layout spec>
- <exact UI copy / labels if building a UI — verbatim>
BOUNDARIES:
- Touch ONLY files inside ALLOWED_PATHS.
- Do not write unrequested prose, reports, or marketing copy.
VERIFY:
- <exact build, test, or render + view_image self-check command>
```

## 4. Dispatch, Fork & Cache Strategy

- **Sequential work (`codex_exec`, `session_mode: "auto"`)**:
  - Automatically reuses the workspace's warm cache lane (including seamlessly across `exec` and multimodal `app-server` turns).
  - Batch cohesive steps (implement + render/test + inspect + fix) into one Work Order.
  - On `status: "budget_reached"` or `status: "timed_out"`, inspect `continuation.recommended_action`; when `can_resume_hot_lane: true`, call `codex_exec` on the same `lane` to continue immediately from cached context.
- **Branch hot context (`codex_fork`)**:
  - Fork a warm `thread_id` or `source_lane` into a new independent thread (optionally persisted to `target_lane`) to run read-only reviews, audits, or alternative implementations without mutating the source lane.
- **Parallel independent modules (`codex_batch_exec`)**:
  - Split independent subtasks with strictly disjoint `allowed_paths` and distinct `lane` names.
  - For heavy parallel batches (>3 min) or persistent parallel workers, pass `async: true` to `codex_batch_exec` (returns `{ batch_id, status: "running", jobs }` immediately without MCP RPC timeouts) and poll each job via `codex_job_status(job_id, wait_sec=30)`.
- **Long-running & persistent tasks**:
  - Launch with `async: true` (and `profile: "persistent"` when deep long-horizon autonomy is warranted), monitor `live_progress` (`elapsed_sec`, `idle_since_last_event_sec`, `recent_commands`) and live `cache_metrics.context_used_pct` via `codex_job_status(job_id, wait_sec=30)`, and abort with `codex_job_cancel` if execution stalls or drifts.

## 5. Mandatory Audit Checklist

Verify every completed job in strict order:
1. **`guard_audit`**: Confirm `passed: true`, `stop_kind: "none"`, empty `scope_violations`, `blocked_reason: null`, and `loop_detected: false`.
2. **`observed_evidence`**: Check actual `files_changed`, `git_diff_stat`, `commands_executed` (exit codes), `tool_calls`, `images_viewed` (on visual self-check tasks), `images_generated`, and `web_searches`.
3. **`continuation`, `quota_status` & `warnings`**: On `budget_reached` or `timed_out`, follow `continuation.recommended_action`; check `quota_status` (5h/7d utilization on Official accounts) and `warnings` for any transient upstream reconnects.
4. **`cache_metrics`**: Review `transport`, `service_tier`, `last_call_cache_hit_pct`, `context_used_pct` (against `context_window`), `turn_output_tokens`, and `turn_reasoning_tokens`. Reset via `codex_cache_manage(action="reset")` when switching to an unrelated topic.
5. **`worker_ack`**: Minimal `{ ok, err }` signal only; never treat as ground truth without inspecting evidence.
6. **Direct spot-check**: Inspect key modified files and rendered screenshots with `read_file` and re-run critical checks when needed.
