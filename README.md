<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg">
  <img alt="codex-executor — Antigravity Orchestrator · GPT-6.3 Astra Execution Engine" src="./assets/banner-dark.svg" width="100%">
</picture>

<br />

<p>
  <a href="https://github.com/WSDyi/codex-executor/releases/tag/v2.2.0"><img src="https://img.shields.io/badge/release-v2.2.0-0ea5e9?style=flat-square&labelColor=0f172a" alt="Release v2.2.0"></a>
  <img src="https://img.shields.io/badge/model-gpt--6.3--astra-6366f1?style=flat-square&labelColor=0f172a" alt="GPT-6.3 Astra">
  <img src="https://img.shields.io/badge/MCP-8%20tools-10b981?style=flat-square&labelColor=0f172a" alt="MCP 8 Tools">
  <img src="https://img.shields.io/badge/node-%3E%3D18%20·%200%20deps-475569?style=flat-square&labelColor=0f172a" alt="Node >= 18 Zero Deps">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-334155?style=flat-square&labelColor=0f172a" alt="MIT License"></a>
</p>

<p>
  <strong>English</strong> &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a> &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;·&nbsp;
  <a href="#benchmarks">Benchmarks</a> &nbsp;·&nbsp;
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#mcp-tools">Tools</a> &nbsp;·&nbsp;
  <a href="./CHANGELOG.md">Changelog</a>
</p>

</div>

---

**Codex Executor** is a zero-dependency [Antigravity](https://antigravity.google) plugin that separates **control** from **execution**: Antigravity acts as the sole orchestrator—owning architecture, work-order scoping, verification, and all user-facing copy—while local Codex CLI (`gpt-6.3-astra`) runs over MCP as a silent, guarded, multimodal execution engine.

| Control Plane · **Antigravity** | Execution Plane · **Codex (`gpt-6.3-astra`)** |
| :--- | :--- |
| Requirement decomposition & architecture | Multi-file implementation, refactoring & debugging |
| **All user-facing copywriting, prose & docs** | UI/CSS/SVG layout polish + `view_image` self-inspection |
| Explicit file boundaries (`allowed_paths` / `forbidden_paths` / `ignore_paths`) | Native `images`, `audios`, and `videos` perception |
| Ground-truth diff, command, quota & visual sign-off | `persistent` long-horizon runs, `web_search`, `long_context`, `image_generation`, and warm `codex_fork` |

---

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/architecture-light.svg">
  <img alt="Codex Executor System Architecture" src="./assets/architecture-dark.svg" width="100%">
</picture>

### What It Does Under the Hood

- **Dual-transport multimodal engine** — Standard turns run on lightweight `codex exec`. When `audios`, `videos`, or `image_detail` (`original` / `high` / `low`) are attached, the runner seamlessly switches to `codex app-server --stdio` while sharing the exact same `thread_id`, guardrails, and prompt cache lane across turns. `.wav`/`.mp3` pass natively via `localAudio`; other audio/video formats extract frames and audio via `ffmpeg`.
- **Official OpenAI Account native passthrough + custom provider overlay** — Detects auth mode automatically (`enrich_model_catalog: "auto"`). Official OpenAI accounts pass through live server metadata (`~/.codex/models_cache.json`) natively—unlocking **`persistent` mode** (long-horizon autonomous execution with scope locking), optional `service_tier: "priority"` (`"fast"`), native `image_generation`, and real-time 5h/7d `quota_status` telemetry. Custom providers automatically receive a cached enriched overlay inside plugin data with zero `~/.codex` mutation.
- **Engine-level runtime guardrails** — Every turn is supervised by a live JSONL watchdog: destructive shell command blocking (`git reset --hard`, force push, root wipes, dotfile edits, remote pipe exec), live `file_change` + post-run Git/FS scope verification (`allowed_paths`, `forbidden_paths`, `ignore_paths`) with hardened truncation-safe non-Git snapshots (20,000-file cap + timestamp/existence verification) and safe `auto_revert_violations`, overlapping sibling-lane isolation, transient temp/lock filtering (`~$*`, `ST_*.tmp`, `__pycache__`), spin-loop breaking, and soft `max_commands` budgets (`status: "budget_reached"` preserving the warm lane).
- **Lean prefix, native `0.180+` flags, persistent lanes & async parallel batches** — Automatically uses `codex-cli 0.180+` first-class flags (`--effort`, `--verbosity`, `--reasoning-summary`, `--web-search`, `--no-subagents`, `--no-read-memories`, `--ignore-rules`) with zero deprecation warnings while disabling desktop UI/plugin/MCP bloat, cutting cold-start input tokens by **~24.5%**. Sequential work reuses warm lanes at **97%–99% cache hit**; `codex_fork` branches any hot thread cleanly; `codex_batch_exec(async: true)` dispatches up to 6 disjoint parallel workers in background, with real-time `live_progress` and context telemetry on `codex_job_status`.

---

## Benchmarks

Calibrated across a 5-task suite (multi-file DAG scheduler + token bucket, 4-module bug hunt, dark dashboard UI with headless render & `view_image` self-inspection, omni-modal image+audio+video synthesis, and RGA CRDT + SQL 3-valued logic evaluator):

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/benchmark-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/benchmark-light.svg">
  <img alt="GPT-6.3 Astra Reasoning Effort Calibration" src="./assets/benchmark-dark.svg" width="100%">
</picture>

<details>
<summary><strong>Reasoning effort presets & when to override the default</strong></summary>

| Preset (`profile`) | `reasoning_effort` | Best For |
| :--- | :--- | :--- |
| `fast` / `worker` | `low` | Routine scripts, mechanical refactors, pure multimodal extraction |
| `balanced` / `logic` *(default)* | `medium` | Multi-file engineering, debugging, UI craft + `view_image`, multimodal tasks |
| `heavy` / `deep` | `high` | Flagship visual polish, complex cross-module architecture, concurrency/security bugs |
| `xhigh` / `max` / `ultra` | `xhigh` / `max` / `ultra` | High-ambiguity formal algorithms where longer latency and higher token cost are justified |
| `persistent` *(Official account)* | `persistent` | Long-horizon autonomous execution & deep self-verification (auto `3600s` timeout / `300` cmd budget; pair with `async: true` + `allowed_paths`) |

- **Speed tier**: Standard speed tier is default (`service_tier` omitted). Pass `service_tier: "priority"` (or `"fast"` on Official accounts) only when faster latency is explicitly requested.
- **Context window**: Standard lanes use the 272K window and soft-rotate at `185,000` tokens. Pass `long_context: true` to opt into the extended window (`872K` on Official accounts, `1.05M` on custom providers) only when a single thread requires it.

</details>

---

## Install

### Prerequisites

- **Antigravity** (2.0 / IDE / CLI) · **Node.js `>= 18`** · **Codex CLI `>= 0.177`** (or Codex Desktop) configured in `~/.codex/config.toml`
- *Optional*: `ffmpeg` / `ffprobe` in `PATH` for `videos` attachment ingestion and non-WAV/MP3 audio transcoding

### Clone into Antigravity Plugins

```powershell
# Windows (PowerShell)
git clone https://github.com/WSDyi/codex-executor.git "$env:USERPROFILE\.gemini\config\plugins\codex-executor"
```

```bash
# macOS / Linux
git clone https://github.com/WSDyi/codex-executor.git ~/.gemini/config/plugins/codex-executor
```

Antigravity discovers the plugin automatically—loading `rules/AGENTS.md`, `skills/codex-orchestrator/SKILL.md`, and starting the `codex-worker` MCP server with zero build steps.

### Verify

```bash
cd ~/.gemini/config/plugins/codex-executor
npm test
```

---

## MCP Tools

All tools are served under the `codex-worker` stdio MCP server:

| Tool | Purpose |
| :--- | :--- |
| `codex_exec` | Run a scoped Work Order with `allowed_paths`, `forbidden_paths`, `ignore_paths`, `images` (`image_detail`), `audios`, `videos`, `web_search`, `long_context`, `enable_image_generation`, `service_tier`, `profile` (incl. `persistent`), `lane`, and `async` |
| `codex_batch_exec` | Dispatch up to 6 independent Work Orders in parallel with upfront disjoint `allowed_paths` validation; supports `async: true` non-blocking dispatch for heavy (>3 min) batches |
| `codex_resume` | Send a guarded follow-up directive to an existing `thread_id` with cache-identical flags |
| `codex_fork` | Fork a warm `thread_id` or `source_lane` into an independent thread (optionally bound to `target_lane`) sharing the warm KV cache |
| `codex_job_status` | Poll live execution (`wait_sec`, `live_progress`, live context fill % & idle stall age) or inspect final `guard_audit`, `observed_evidence`, `continuation`, `quota_status`, and `cache_metrics` |
| `codex_job_cancel` | Immediately terminate a running Codex worker process tree |
| `codex_cache_manage` | Inspect (`status`), reset (`reset`), or prune (`prune`) persistent workspace cache lanes |
| `codex_health` | Check Codex binary discovery, CLI version, auth mode (`official` vs `custom_provider`), live `quota_status`, native capabilities, `ffmpeg`/`ffprobe` readiness, and active lanes |

---

<details>
<summary><strong>Configuration (<code>mcp_config.json</code> environment variables)</strong></summary>

| Variable | Default | Description |
| :--- | :--- | :--- |
| `CODEX_DEFAULT_MODEL` | `gpt-6.3-astra` | Default Codex model slug |
| `CODEX_DEFAULT_REASONING_EFFORT` | `medium` | Default reasoning effort (`low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent`) |
| `CODEX_DEFAULT_WEB_SEARCH` | `disabled` | Default native web search mode (`disabled`, `cached`, `indexed`, `live`) |
| `CODEX_DEFAULT_VERBOSITY` | `low` | Default model output verbosity (`low`, `medium`, `high`) |
| `CODEX_AUTO_ROTATE_TOKENS` | `185000` | Soft context threshold before rotating a standard-window lane |
| `CODEX_LANE_IDLE_MINUTES` | `45` | Idle expiration window for warm lane reuse |
| `CODEX_LANE_RETENTION_HOURS` | `24` | Retention cutoff for automatic pruning of `lanes.json` |
| `CODEX_MAX_STORED_JOBS` | `200` | Maximum stored job log triplets retained on disk |
| `CODEX_DEFAULT_MAX_COMMANDS` | `120` | Default per-job soft shell command budget |
| `CODEX_MAX_CONSECUTIVE_RECONNECTS` | `15` | Transient network reconnect tolerance before aborting a job |
| `CODEX_BIN` | *(auto)* | Optional explicit path to the `codex` binary |

</details>

<details>
<summary><strong>Repository Layout</strong></summary>

```text
codex-executor/
├── plugin.json                         # Antigravity plugin manifest
├── mcp_config.json                     # Stdio MCP server configuration
├── package.json                        # Zero-dependency ESM package metadata
├── CHANGELOG.md                        # Release history
├── assets/
│   ├── logo.svg                        # Plugin icon
│   ├── banner-{dark,light}.svg         # Adaptive GitHub hero banners
│   ├── architecture-{dark,light}.svg   # Adaptive 3-tier system blueprint
│   └── benchmark-{dark,light}.svg      # Adaptive effort calibration chart
├── rules/AGENTS.md                     # Always-on orchestration rules
├── skills/codex-orchestrator/SKILL.md  # Orchestration playbook
├── prompts/
│   ├── codex-worker.md                 # Minimal silent worker instructions
│   └── worker-output-schema.json       # 2-field JSON ACK schema ({"ok","err"})
└── server/
    ├── index.mjs                       # Zero-dependency MCP stdio server (8 tools)
    ├── codex-runner.mjs                # Dual-transport runner, multimodal ingestion, guardrails, lanes, fork
    └── test-mcp.mjs                    # Unit & live integration test suite
```

</details>

---

<div align="center">
  <sub>MIT License · Built by <a href="https://github.com/WSDyi">WSDyi</a></sub>
</div>
