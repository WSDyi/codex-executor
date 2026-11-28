---
name: codex-orchestrator
description: >-
  Orchestration playbook for driving Codex CLI (gpt-6.2-sol, reasoning_effort=max)
  as a strictly guarded, high-cache, minimal-output execution worker via the
  codex-worker MCP server. Covers file-scope caging (allowed_paths/forbidden_paths),
  real-time watchdog audits, workspace cache-lane reuse, and parallel codex_batch_exec.
---

# Codex Orchestrator Playbook

Use this workflow when delegating concrete coding, refactoring, script execution, or debugging work to Codex through `codex-worker`.

## 1. Lock Specification & File Scope First

Before calling `codex_exec` or `codex_batch_exec`:
1. Inspect the target codebase (`read_file`) and finalize architecture, interfaces, UI tokens, and any user-facing text yourself.
2. Specify explicit **`allowed_paths`** (including expected intermediate/render output directories such as `_build/renders/`) and **`forbidden_paths`** (e.g., `[".env", "package.json", "docs/"]`).
3. Keep `strict_guard: true` and `auto_revert_violations: true` (default when scope paths are provided).

## 2. Write Imperative, Unambiguous Work Orders

```text
OBJECTIVE: <1 imperative sentence>
EXACT SPEC:
- <file 1>: <exact logic, signature, or behavior>
- <file 2>: <exact logic, signature, or behavior>
BOUNDARIES:
- Touch ONLY files inside ALLOWED_PATHS.
- Do not refactor unrelated code, reformat untouched lines, or add extra docs/files.
VERIFY:
- <exact build, lint, or test command>
```

## 3. Dispatch & Cache Strategy

- **Sequential repository work (`codex_exec`, default `profile: "max"`, `session_mode: "auto"`)**:
  - Automatically reuses the workspace's warm cache lane for `(cwd, lane, model, effort, sandbox)`.
  - Batch cohesive steps (implement + wire + test + fix) into a single Work Order so internal tool iterations stay on one cached prefix.
  - For heavy compute workloads (e.g., long statistical regressions, large data pipelines, or multi-stage builds exceeding ~20 commands or ~15 minutes), split execution into 2–3 sequential turns on the **same `lane`** to retain warm prefix caching without risking single-turn timeouts.
- **Parallel independent modules (`codex_batch_exec` or concurrent `async: true` lanes)**:
  - Split independent subtasks with strictly disjoint `allowed_paths` and distinct `lane` names.
  - Prefer `codex_batch_exec` for upfront disjoint-path validation; overlapping concurrent `codex_exec(async: true)` jobs in the same workspace are also tracked automatically by sibling-lane isolation when each lane declares explicit `allowed_paths`.
- **Long-running tasks**:
  - Launch with `async: true` and `timeout_sec: 1200..3600`, monitor with `codex_job_status(job_id, wait_sec=30)`, and abort with `codex_job_cancel` if execution drifts.

## 4. Mandatory Audit Checklist

Verify every completed job in strict order:
1. **`guard_audit`**: Confirm `passed: true`, empty `scope_violations`, `blocked_reason: null`, and `loop_detected: false`.
2. **`observed_evidence`**: Check actual `files_changed`, `git_diff_stat`, and `commands_executed` (exit codes).
3. **`cache_metrics`**: Review `last_call_cache_hit_pct`, `context_used_pct`, `turn_output_tokens`, and `turn_reasoning_tokens`. Reset via `codex_cache_manage(action="reset")` when switching to an unrelated topic.
4. **`worker_ack`**: Minimal `{ ok, err }` signal only; never treat as ground truth without inspecting evidence.
5. **Direct spot-check**: Read key modified files with `read_file` and re-run critical tests when needed.
