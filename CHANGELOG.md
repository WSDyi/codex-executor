# Changelog

All notable changes to **Codex Executor** are documented in this file.

## [2.2.0] — 2026-12-24

### Added
- **`codex-cli 0.180+` native CLI flag routing**: Automatically detects Codex CLI semver and switches `exec` / `resume` / `fork` onto first-class flags (`--effort`, `--verbosity`, `--reasoning-summary`, `--web-search`, `--service-tier`, `--no-subagents`, `--no-read-memories`, `--ignore-rules`), eliminating all `-c` deprecation warnings and cutting cold-start input prefix by ~24.5% (removing `<multi_agent_role>` and trimming `<environment_context>`). Retains full backward compatibility on older CLIs and `app-server`.
- **Dynamic desktop bloat & user MCP isolation in `lean_mode`**: Automatically discovers and disables configured `[mcp_servers.*]` entries from `~/.codex/config.toml` and disables newly-stable `0.180+` desktop/UI/memory features (`browser_use_external`, `hooks`, `external_agent_memory_import`, `model_catalog_in_context`, `sleep_tool`, `tui_*`, etc.) while preserving `code_mode_host`, `view_image`, `unified_exec`, and Windows sandbox settings.
- **Live running-job telemetry (`live_progress`)**: `codex_job_status` on running jobs now returns `live_progress` (`elapsed_sec`, `idle_since_last_event_sec` stall detector, `commands_completed`, `failed_commands`, `file_events`, `tool_calls`, `recent_commands`) plus throttled live rollout `context_used_pct` and `quota_status`.
- **Stale `models_cache.json` drift detection in `codex_health`**: Reports `cli_features`, `cache_client_version`, `cache_fetched_at`, and `cache_stale_warning` when an external tool writes an older `client_version` into `~/.codex/models_cache.json`.
- **Configurable transient network resilience (`CODEX_MAX_CONSECUTIVE_RECONNECTS`)**: Raised transient TLS/network reconnect tolerance from 8 to 15 to protect long cached jobs from brief proxy/VPN drops while keeping non-retryable auth/billing/4xx errors failing fast at 2 attempts.

### Fixed
- **Restored `view_image` / `web_search` / `image_generation` telemetry on `codex-cli 0.178–0.180+` code-mode runs**: Added `item.type === "tool_call"` tracking (`observed_evidence.tool_calls`) and rollout `event_msg.item_completed` parsing for `ImageView` (with `file:///` URI decoding), `WebSearch`, and `ImageGeneration` events emitted through `code_mode_host`.

## [2.1.0] — 2026-12-14

### Added
- **Official OpenAI Account native passthrough (`enrich_model_catalog: "auto"`)**: Automatically detects Official Account auth (`auth_mode: "official"`) vs. custom providers (`auth_mode: "custom_provider"`). On Official accounts, skips `-c model_catalog_json` override so live server metadata (`~/.codex/models_cache.json`) flows through natively, while custom providers continue receiving the runtime enriched overlay automatically.
- **Persistent Mode (`reasoning_effort: "persistent"` / `profile: "persistent"`)**: Full support for Official Account long-horizon autonomous execution, with automatic persistent defaults (`timeout_sec: 3600`, max `28800`; `max_commands: 300`, max `1000`) and a dedicated persistent scope-lock directive ensuring extra verification effort stays strictly inside `allowed_paths`.
- **Official Fast tier, native `image_generation`, and live `quota_status` telemetry**: Supports `service_tier: "priority"` (with `"fast"` alias on Official accounts), captures `observed_evidence.images_generated`, adapts `long_context` auto-compact/rotation limits to Official `872K` windows, and surfaces real-time 5h/7d subscription utilization (`quota_status`) in `codex_health` and job reports.
- **Asynchronous parallel batch dispatch (`codex_batch_exec(async: true)`)**: Validates disjoint `allowed_paths` upfront, launches all batch workers concurrently in background, and immediately returns `{ batch_id, status: "running", total, jobs }` to prevent MCP client RPC timeouts on heavy (>3 min) parallel workloads.
- **Explicit runtime ignore list (`ignore_paths`)**: Allows callers to exclude expected external daemon/runtime log or state mutations (e.g. `logs/*.log`, `state/state.json`) from post-run scope audits across `codex_exec`, `codex_batch_exec`, `codex_resume`, and `codex_fork`.
- **Lean `multi_agent_v2` gating (`enable_subagents`)**: Disables Codex's internal `multi_agent_v2` subagents by default in `lean_mode` so prompt prefix stays compact and orchestration remains centralized in Antigravity, with per-call opt-in via `enable_subagents: true`.

### Fixed
- **Critical non-Git filesystem snapshot truncation & auto-revert safety**: Raised `captureFsSnapshot` limit from `800` to `20,000` entries (depth 8, deterministic sorting) and hardened `diffFsSnapshots` against alphabetical cutoff shifts (verifies `fs.existsSync` before reporting deletions and checks creation/modification timestamps when truncated). Added a non-Git `auto_revert_violations` safety lock so pre-existing files or unattributed `forbidden_paths` entries are never deleted.
- **Clean timeout diagnostics & commentary separation**: Separated intermediate `phase: "commentary"` status updates (`observed_evidence.last_commentary`) from final structured `worker_ack`, and set `guard_audit.stop_kind: "timeout"` explicitly on job timeouts.

## [2.0.0] — 2026-12-12

### Added
- **GPT-6.3 Astra default engine**: Switched default model to `gpt-6.3-astra` with empirically calibrated default `reasoning_effort="medium"` (`profile: "balanced"`) on standard speed tier, plus full support for `low`, `medium`, `high`, `xhigh`, `max`, and `ultra`.
- **Dual-transport native multimodal execution**:
  - Automatic routing to `codex app-server --stdio` when `audios`, `videos`, or non-default `image_detail` (`original` / `high` / `low`) are provided, while sharing the exact same threads, guardrails, and prompt cache lanes with `codex exec`.
  - Native `localAudio` support for `.wav`/`.mp3`, plus automatic `ffmpeg` transcoding for `.m4a`, `.ogg`, `.flac`, `.aac`, `.opus`, and `.webm`.
  - Automatic `videos` ingestion (`.mp4`, `.mov`, `.webm`, `.mkv`, `.avi`) extracting evenly spaced timestamped keyframes (`video_max_frames`, default 8) and synchronized audio track via `ffprobe`/`ffmpeg`.
- **Runtime-enriched model catalog overlay**: Generates a cached overlay in plugin data (never mutating `~/.codex`) to ensure `apply_patch` (`file_change` events), `unified_exec`, parallel tool calls, `image_detail: "original"`, `model_verbosity`, and `audio` modality work consistently behind custom providers.
- **Cache-preserving thread forking (`codex_fork`)**: New 8th MCP tool for branching a warm `thread_id` or `source_lane` into an independent thread (optionally bound to `target_lane`) while preserving the warm KV cache prefix.
- **Opt-in `web_search` & `1.05M` `long_context`**: Defaults to `web_search="disabled"` (~2.5k–3.5k cold prefix tokens) and 272K window (185K soft rotation) to avoid tiered >272K pricing, with per-call opt-in for `web_search: "live" | "cached" | "indexed"` and `long_context: true`.
- **Soft command budgets & structured continuation**: Reaching `max_commands` (default raised to `120`) now stops cleanly with `status: "budget_reached"`, preserves the hot cache lane, and returns actionable `continuation` guidance.
- **Expanded evidence & self-inspection telemetry**: Captures `observed_evidence.images_viewed` (for `view_image` visual QA) and `observed_evidence.web_searches`, plus automatic lane/job log pruning (`CODEX_LANE_RETENTION_HOURS=24`, `CODEX_MAX_STORED_JOBS=200`) and compact `codex_health` / `codex_cache_manage` outputs.
- **Adaptive Dark/Light GitHub visuals & bilingual docs**: Added adaptive SVG hero banners, system architecture diagrams, empirical benchmark charts, and `README.zh-CN.md`.

### Changed
- **Expanded role boundary**: Codex (`gpt-6.3-astra`) can now handle UI/CSS/SVG visual craft with `view_image` self-inspection and native multimodal inputs, while Antigravity strictly retains orchestration, architecture, verification, and all user-facing copywriting/prose.
- **Codex CLI `0.176+ / 0.177+` compatibility**: Explicitly sets `approval_policy="never"`, `model_verbosity="low"`, removes obsolete `skill_search` flag, and strips `0.177` desktop bloat (`pets`, `pets_creation`, `plugin_sharing`).
- **Read-only `forbidden_paths` semantics**: Clarified that Codex may read files in `forbidden_paths` as inputs/references while prohibiting all writes and deletes.

### Fixed
- Transient upstream `Reconnecting...` notices are now logged as `warnings` rather than marking `exit_code: 0` jobs as failed, while non-retryable billing/auth errors and prolonged reconnect loops fail fast.
- Empty or `undefined` work orders now fail fast before spawning Codex.

## [1.0.1] — 2026-11-28

### Fixed
- Added global overlapping sibling-lane isolation across both `codex_batch_exec` and concurrent `codex_exec(async: true)` jobs.
- Tightened `system_destructive_cmd` watchdog pattern to shell boundaries so code calls such as `config.shutdown()` do not trigger false blocks.
- Added transient lock/temp file filtering (`~$*`, `.~lock.*`, `ST_*.tmp`, `*.tmp`, `__pycache__`, `.DS_Store`, `Thumbs.db`).

## [1.0.0] — 2026-11-28

### Added
- Initial release of Codex Executor with 7 MCP tools (`codex_exec`, `codex_batch_exec`, `codex_resume`, `codex_job_status`, `codex_job_cancel`, `codex_cache_manage`, `codex_health`), runtime guardrails, persistent workspace cache lanes, and zero npm dependencies.
