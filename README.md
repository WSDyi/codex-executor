<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg">
  <img alt="codex-executor — Antigravity Orchestrator · GPT-6.3 Astra Execution Engine" src="./assets/banner-dark.svg" width="100%">
</picture>

<br />

<p>
  <a href="https://github.com/WSDyi/codex-executor/releases/tag/v2.0.0"><img src="https://img.shields.io/badge/release-v2.0.0-0ea5e9?style=flat-square&labelColor=0f172a" alt="Release v2.0.0"></a>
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
| Explicit file boundaries (`allowed_paths` / `forbidden_paths`) | Native `images`, `audios`, and `videos` perception |
| Ground-truth diff, command & visual sign-off | Opt-in `web_search`, `1.05M` context, and warm `codex_fork` |

---

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/architecture-light.svg">
  <img alt="Codex Executor System Architecture" src="./assets/architecture-dark.svg" width="100%">
</picture>

### What It Does Under the Hood

- **Dual-transport multimodal engine** — Standard turns run on lightweight `codex exec`. When `audios`, `videos`, or `image_detail` (`original` / `high` / `low`) are attached, the runner seamlessly switches to `codex app-server --stdio` while sharing the exact same `thread_id`, guardrails, and prompt cache lane across turns. `.wav`/`.mp3` pass natively via `localAudio`; other audio/video formats extract frames and audio via `ffmpeg`.
- **Runtime catalog overlay (zero `~/.codex` mutation)** — Automatically builds a cached capability overlay inside plugin data so `gpt-6.3-astra` gets native `apply_patch` (`file_change` events), `unified_exec`, parallel tool calls, `image_detail: "original"`, `model_verbosity="low"`, and native `audio` modality—even behind third-party API switchers or minimal catalogs.
- **Engine-level runtime guardrails** — Every turn is supervised by a live JSONL watchdog: destructive shell command blocking (`git reset --hard`, force push, root wipes, dotfile edits, remote pipe exec), live `file_change` + post-run Git/FS scope verification with `auto_revert_violations`, overlapping sibling-lane isolation, transient temp/lock filtering (`~$*`, `ST_*.tmp`, `__pycache__`), spin-loop breaking, and soft `max_commands` budgets (`status: "budget_reached"` preserving the warm lane).
- **Lean prefix, persistent lanes & `codex_fork`** — Disables desktop UI/plugin bloat and defaults `web_search="disabled"` + `approval_policy="never"`, cutting cold input tokens to **2.5k–3.5k**. Sequential work reuses warm lanes at **94%–98% cache hit**; `codex_fork` branches any hot thread or lane into an independent workspace branch without polluting the source thread.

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
| `xhigh` / `max` / `ultra` | `xhigh` / `max` / `ultra` | High-ambiguity formal algorithms where 3x–6x output cost and longer latency are justified |

- **Speed tier**: Standard speed tier is left as default (`service_tier` omitted).
- **272K pricing boundary**: Standard lanes soft-rotate at `185,000` tokens to remain below tiered >272K pricing. Pass `long_context: true` to opt into the `1.05M` window (`997,500` effective) only when a single thread requires it.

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
| `codex_exec` | Run a scoped Work Order with `allowed_paths`, `forbidden_paths`, `images` (`image_detail`), `audios`, `videos`, `web_search`, `long_context`, `profile`, `lane`, and `async` |
| `codex_batch_exec` | Dispatch up to 6 independent Work Orders in parallel (max 4 concurrent) with upfront disjoint `allowed_paths` validation |
| `codex_resume` | Send a guarded follow-up directive to an existing `thread_id` with cache-identical flags |
| `codex_fork` | Fork a warm `thread_id` or `source_lane` into an independent thread (optionally bound to `target_lane`) sharing the warm KV cache |
| `codex_job_status` | Poll live command execution (`wait_sec`) or inspect final `guard_audit`, `observed_evidence`, `continuation`, and `cache_metrics` |
| `codex_job_cancel` | Immediately terminate a running Codex worker process tree |
| `codex_cache_manage` | Inspect (`status`), reset (`reset`), or prune (`prune`) persistent workspace cache lanes |
| `codex_health` | Check Codex binary discovery, CLI version, enriched catalog overlay, `ffmpeg`/`ffprobe` readiness, and active lanes |

---

<details>
<summary><strong>Configuration (<code>mcp_config.json</code> environment variables)</strong></summary>

| Variable | Default | Description |
| :--- | :--- | :--- |
| `CODEX_DEFAULT_MODEL` | `gpt-6.3-astra` | Default Codex model slug |
| `CODEX_DEFAULT_REASONING_EFFORT` | `medium` | Default reasoning effort (`low`, `medium`, `high`, `xhigh`, `max`, `ultra`) |
| `CODEX_DEFAULT_WEB_SEARCH` | `disabled` | Default native web search mode (`disabled`, `cached`, `indexed`, `live`) |
| `CODEX_DEFAULT_VERBOSITY` | `low` | Default model output verbosity (`low`, `medium`, `high`) |
| `CODEX_AUTO_ROTATE_TOKENS` | `185000` | Soft context threshold before rotating a standard-window lane |
| `CODEX_LANE_IDLE_MINUTES` | `45` | Idle expiration window for warm lane reuse |
| `CODEX_LANE_RETENTION_HOURS` | `24` | Retention cutoff for automatic pruning of `lanes.json` |
| `CODEX_MAX_STORED_JOBS` | `200` | Maximum stored job log triplets retained on disk |
| `CODEX_DEFAULT_MAX_COMMANDS` | `120` | Default per-job soft shell command budget |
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
