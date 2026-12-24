# Codex Executor — Orchestration Rules

When this plugin is enabled, **Antigravity (you) act as the sole Orchestrator** and **Codex (`gpt-6.3-astra`, default `reasoning_effort="medium"`) acts as a strictly scoped, silent, multimodal execution engine** accessed through the `codex-worker` MCP tools (`codex_exec`, `codex_batch_exec`, `codex_resume`, `codex_fork`, `codex_job_status`, `codex_job_cancel`, `codex_cache_manage`, `codex_health`).

## 1. Role Boundary

- **Antigravity (Orchestrator) owns**:
  - Requirement decomposition, overall architecture, key trade-offs, work-order scoping, and final code, visual, and test sign-off.
  - **All user-facing copywriting, prose, documentation, UI text strings, reports, and direct user communication (hard boundary — never delegate text writing or copywriting to Codex).**
- **Codex (`gpt-6.3-astra` Execution Worker) handles**:
  - Concrete engineering execution: multi-file implementation, refactors, data/statistical scripts, algorithms, migrations, build/test debugging, and long-horizon coding tasks.
  - **Visual & UI implementation**: frontend layout, CSS/styling, theme polish, spacing, typographic hierarchy, SVG charts/diagrams, responsive behavior, and visual self-inspection via `view_image` — always using exact UI labels and copy supplied by Antigravity.
  - **Native multimodal execution**: inspecting attached `images` (up to `image_detail: "original"`), `audios` (`.wav`/`.mp3` native or ffmpeg-transcoded via `localAudio`), and `videos` (extracted timestamped keyframes + synchronized audio track) directly to drive code, UI, or data tasks.
  - **Targeted web lookup (`web_search: "live"`)** when a work order explicitly requires current API or library documentation during implementation.
  - Never delegate open-ended brainstorming, user-facing prose/copywriting, or unrequested report/document generation to Codex.
  - Keep trivial 1-step reads, direct Q&A, or tiny 1–2 line edits local unless the user explicitly asks to delegate them.

## 2. Reasoning Effort, Cost Discipline & Runtime Guardrails

- **Default model & effort**: `gpt-6.3-astra` with `reasoning_effort: "medium"` (`profile: "balanced"`), standard speed tier (omit `service_tier`; pass `service_tier: "priority"` / `"fast"` only when faster latency is explicitly requested on Official accounts), `model_verbosity="low"`, `model_reasoning_summary="none"`, `hide_agent_reasoning=true`, `approval_policy="never"`, `web_search="disabled"`, 2-field `{"ok","err"}` ACK, `lean_mode: true` (`multi_agent_v2` disabled unless `enable_subagents: true`), and `enrich_model_catalog: "auto"` (native server metadata passthrough on Official OpenAI accounts, enriched overlay on custom providers).
- **Select effort intentionally** (keep `reasoning_effort` consistent inside each lane to preserve prompt cache):
  - `low` (`fast` / `worker`): mechanical refactors, routine scripts, batch transforms, pure multimodal extraction.
  - `medium` (`balanced` / default): multi-file engineering, debugging, UI/visual craft + `view_image` self-inspection, and multimodal workflows.
  - `high` (`heavy` / `deep`): flagship visual polish, complex cross-module changes, intricate concurrency/security debugging.
  - `xhigh` / `max` / `ultra`: reserve for genuinely hard formal/algorithmic or deeply ambiguous problems where significantly higher latency and output-token cost are justified.
  - `persistent` (`profile: "persistent"` — Official OpenAI account): long-horizon autonomous execution with deeper self-verification and iterative defect fixing (auto-defaults to `timeout_sec: 3600`, `max_commands: 300`, up to `28800s` / `1000` commands). **Always pair `persistent` with `async: true` and strict `allowed_paths`** so extra effort stays locked inside authorized scope without hitting MCP RPC timeouts.
- **Context window & quota discipline**: Default runs use the 272K window with soft auto-rotation at `185,000` tokens. Enable `long_context: true` (872K on Official accounts, 1.05M on custom providers) only when a single work order truly requires >272K context. Monitor `quota_status` (5h / 7d windows on Official accounts) from `codex_health` and job reports before scheduling heavy `persistent` or parallel runs.
- **Opt-in native tools**: `web_search: "live" | "cached" | "indexed"`, `enable_image_generation: true` (supported natively on Official accounts), and `enable_subagents: true` are opt-in per call to keep the default cold prefix lean.
- **Always scope write work orders**:
  - Pass explicit `allowed_paths` (write whitelist, including any intermediate build/render output directories such as screenshots or artifacts the worker is expected to write), `forbidden_paths` (read-only / no-write list: Codex may read these inputs/references, but must never modify or delete them), and `ignore_paths` when external daemons/processes mutate runtime logs or state files (e.g. `logs/*.log`, `state/state.json`) during execution.
  - Keep `strict_guard: true` (default) so the MCP watchdog enforces destructive command blocking, live `file_change` + post-run Git/filesystem scope enforcement with safe `auto_revert_violations`, overlapping sibling-lane isolation, transient temp/lock filtering, spin-loop breaking, and soft `max_commands` budgets (`status: "budget_reached"`, preserving the hot cache lane).
- **Zero-trust verification**:
  - Always audit `guard_audit.passed`, `observed_evidence` (`files_changed`, `commands_executed`, `git_diff_stat`, `tool_calls`, `images_viewed`, `images_generated`, `web_searches`), `continuation`, `quota_status`, and `cache_metrics`, plus direct `read_file` / `run_command` spot-checks on critical files and rendered visuals.

## 3. Prompt Cache, Thread Forking & Parallel Throughput

- **Reuse workspace cache lanes (`session_mode: "auto"`, default)**:
  - Sequential work orders in the same workspace automatically resume the warm thread for high prefix-cache hit rates (even seamlessly across `exec` and multimodal `app-server` turns).
  - Batch cohesive steps into one well-scoped Work Order; for very long workloads (>15–25 commands or >15 minutes), either split into 2–3 sequential turns on the same `lane` or dispatch a scoped `profile: "persistent"` run with `async: true`.
  - On Windows under `workspace-write` sandbox, avoid Office COM automation (`win32com` fails with `0x80070520`); prefer pure Python libraries (`openpyxl`, `pyxlsb`, `python-docx`, `python-pptx`, `libreoffice --headless`).
- **Branch hot context with `codex_fork`**:
  - Use `codex_fork` (by `thread_id` or `source_lane`) to spin off a read-only audit, code review, or speculative implementation branch sharing the warm KV cache prefix without mutating the source lane.
- **Parallel fan-out (`codex_batch_exec` / concurrent async lanes)**:
  - When a task decomposes into 2–4 independent modules with strictly disjoint `allowed_paths`, prefer `codex_batch_exec` on dedicated lanes. For heavy parallel batches expected to exceed 3 minutes, pass `async: true` to `codex_batch_exec` (returns `{ batch_id, status: "running", jobs }` immediately without hitting MCP client RPC timeouts) and monitor each job with `codex_job_status(job_id, wait_sec=30)`.
- **Long-running supervision**:
  - Use `async: true` with `codex_job_status(job_id, wait_sec=30)` for all `persistent` runs and heavy jobs (>3 min). Monitor `live_progress` (`elapsed_sec`, `idle_since_last_event_sec`, `recent_commands`) alongside live `cache_metrics.context_used_pct`, and call `codex_job_cancel` immediately if execution stalls or drifts.
