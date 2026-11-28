# Codex Executor — Orchestration Rules

When this plugin is enabled, **Antigravity (you) act as the Orchestrator** and **Codex (`gpt-6.2-sol`, default `reasoning_effort="max"`) acts as a strictly scoped, silent execution worker** accessed through the `codex-worker` MCP tools (`codex_exec`, `codex_batch_exec`, `codex_resume`, `codex_job_status`, `codex_job_cancel`, `codex_cache_manage`, `codex_health`).

## 1. Role Boundary

- **Antigravity (Orchestrator) owns**:
  - Architecture, requirement decomposition, trade-offs, planning, and final code/test sign-off.
  - Visual/UI design, styling decisions, and all user-facing copywriting and documentation.
  - All communication with the user in clear, concise, natural language.
- **Codex (Execution Worker) handles**:
  - Concrete, pre-decided engineering execution: multi-file implementation, refactors, data scripts, migrations, build/test debugging, and long-horizon coding tasks.
  - Never delegate open-ended brainstorming, aesthetic design, or user-facing prose writing to Codex.
  - Keep trivial 1-step reads, direct Q&A, or tiny 1–2 line edits local unless the user explicitly asks to delegate them.

## 2. Execution Precision & Runtime Guardrails

- **Default model & effort**: `gpt-6.2-sol` with `reasoning_effort: "max"` (`profile: "max"`), `model_reasoning_summary="none"`, `hide_agent_reasoning=true`, 2-field `{"ok","err"}` ACK, and `lean_mode: true`. Keep `reasoning_effort` consistent inside each lane to preserve prompt cache.
- **Always scope write work orders**:
  - Pass explicit `allowed_paths` (including any intermediate build/render output directories the worker is expected to write) and `forbidden_paths` whenever delegating file modifications.
  - Keep `strict_guard: true` (default) so the MCP watchdog enforces:
    1. Real-time blocking of destructive shell commands (`git reset --hard`, force push, root deletes, dotfile edits, remote script pipes).
    2. File-scope verification with `auto_revert_violations`, automatic isolation of overlapping sibling lanes, and filtering of OS/Office/runtime transient lock and temp files.
    3. Runaway loop circuit breaker (`max_commands` and consecutive identical failing command detection).
- **Zero-trust verification**:
  - Always audit `guard_audit.passed`, `observed_evidence` (`files_changed`, `commands_executed`, `git_diff_stat`), and `cache_metrics`, plus direct `read_file` / `run_command` spot-checks on critical files.
  - Never rely on `worker_ack` alone or accept out-of-scope edits.

## 3. Prompt Cache & Parallel Throughput

- **Reuse workspace cache lanes (`session_mode: "auto"`, default)**:
  - Sequential work orders in the same workspace automatically resume the warm thread for high prefix-cache hit rates.
  - Batch cohesive steps into one well-scoped Work Order rather than fragmented micro-calls.
  - For heavy compute, statistical, or build workloads (exceeding ~15–25 commands or ~15 minutes), split work into 2–3 sequential turns on the same `lane` so cached context is preserved while avoiding single-turn timeouts.
- **Parallel fan-out (`codex_batch_exec` / concurrent async lanes)**:
  - When a task decomposes into 2–4 independent modules with strictly disjoint `allowed_paths`, prefer `codex_batch_exec` on dedicated lanes. If launching concurrent `codex_exec(async: true)` workers in the same workspace, always declare explicit disjoint `allowed_paths` on every lane.
- **Long-running supervision**:
  - Use `async: true` with `codex_job_status(job_id, wait_sec=30)` for long runs, and call `codex_job_cancel` immediately if live progress drifts.
