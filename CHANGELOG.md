# Changelog

All notable changes to **Codex Executor** are documented in this file.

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
