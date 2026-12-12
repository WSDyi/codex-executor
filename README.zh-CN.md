<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg">
  <img alt="codex-executor — Antigravity 总控 · GPT-6.3 Astra 执行引擎" src="./assets/banner-dark.svg" width="100%">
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
  <a href="./README.md">English</a> &nbsp;·&nbsp;
  <strong>简体中文</strong> &nbsp;·&nbsp;
  <a href="#系统架构">系统架构</a> &nbsp;·&nbsp;
  <a href="#基准实测">基准实测</a> &nbsp;·&nbsp;
  <a href="#快速安装">快速安装</a> &nbsp;·&nbsp;
  <a href="#mcp-工具清单">工具清单</a> &nbsp;·&nbsp;
  <a href="./CHANGELOG.md">更新日志</a>
</p>

</div>

---

**Codex Executor** 是一个零依赖的 Antigravity 插件，通过清晰的**控制面 / 执行面分离**架构，让 **Antigravity** 专注于规划、架构、边界管控、验收与全部文本写作，同时将本地 **Codex CLI（`gpt-6.3-astra`）** 经由 MCP 封装为受实时围栏约束、原生全模态、高缓存命中的静默执行引擎。

| 控制面 · **Antigravity（唯一总控）** | 执行面 · **Codex（`gpt-6.3-astra`）** |
| :--- | :--- |
| 需求拆解、整体架构与方案权衡 | 多文件工程实现、重构、脚本与深度调试 |
| **全部面向用户的文案、文本、文档与界面措辞** | 前端布局、样式与 SVG 图形打磨 + `view_image` 截图自检 |
| 明确文件白名单（`allowed_paths`）与只读边界（`forbidden_paths`） | 原生 `images`、`audios`、`videos` 全模态输入感知 |
| 真实 Diff、命令退出码与视觉效果最终验收 | 按需 `web_search`、`1.05M` 长上下文与热缓存 `codex_fork` |

---

## 系统架构

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/architecture-light.svg">
  <img alt="Codex Executor 系统架构" src="./assets/architecture-dark.svg" width="100%">
</picture>

### 核心机制

- **双通道原生全模态引擎** — 常规任务走轻量 `codex exec`；当传入 `audios`、`videos` 或显式 `image_detail`（如 `"original"` 原图精度）时，自动切换至 `codex app-server --stdio` 通道，并与常规 `exec` 共享同一 `thread_id`、同一套实时围栏及热缓存车道。`.wav`/`.mp3` 原生直通 `localAudio`，其余音视频格式通过 `ffmpeg` 自动抽帧与提取同步音轨。
- **运行时模型目录补全（零侵入 `~/.codex`）** — 在插件数据目录中自动生成增强模型目录覆盖层（不改写用户本机配置），确保即便在自定义网关或精简目录配置下，依然完整解锁原生 `apply_patch`（触发实时 `file_change` 事件）、`unified_exec`、并行工具调用、`image_detail: "original"`、`model_verbosity="low"` 与原生音频模态。
- **引擎级运行时安全围栏** — 全程监听事件流并执行实时阻断：危险命令拦截（`git reset --hard`、强推、根目录删除、敏感配置修改、远程管道执行）、实时 `file_change` 与运行后 Git/文件系统双校验（支持 `auto_revert_violations` 自动回滚）、并行并发车道互不干扰隔离、临时锁文件过滤（`~$*`、`ST_*.tmp`、`__pycache__`）、死循环熔断，以及软命令预算保护（到达 `max_commands` 时以 `budget_reached` 干净停机并保留热缓存车道）。
- **极简前缀、持久缓存车道与 `codex_fork`** — 自动关闭桌面端冗余特性并默认 `web_search="disabled"` 与 `approval_policy="never"`，将冷启动输入压低至 **2.5k–3.5k tokens**。连续任务自动复用热线程，缓存命中率达 **94%–98%**；`codex_fork` 可从任意热线程或车道直接分叉独立分支，在不污染主车道的前提下复用热 KV 缓存。

---

## 基准实测

基于 5 项实机任务套件（多文件 DAG 调度器与令牌桶、4 模块深层 Bug 排错、暗色仪表盘渲染与 `view_image` 自检、原图+语音+视频全模态联动、分布式 RGA CRDT + SQL 三值逻辑求值器）的全档位校准结果：

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/benchmark-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./assets/benchmark-light.svg">
  <img alt="GPT-6.3 Astra 思考强度实测对比" src="./assets/benchmark-dark.svg" width="100%">
</picture>

<details>
<summary><strong>思考强度档位建议与定价边界说明</strong></summary>

| 预设（`profile`） | `reasoning_effort` | 适用场景 |
| :--- | :--- | :--- |
| `fast` / `worker` | `low` | 常规脚本、批量机械改造、纯多模态信息提取 |
| `balanced` / `logic` *（默认）* | `medium` | 多文件开发、调试、UI 视觉打磨 + `view_image` 自检、多模态任务 |
| `heavy` / `deep` | `high` | 重点视觉精修、跨模块复杂架构、疑难并发与安全排错 |
| `xhigh` / `max` / `ultra` | `xhigh` / `max` / `ultra` | 极高难度形式化/算法问题（输出与思考费用约为默认档的 3–6 倍） |

- **速度档位**：默认保持标准速度档（不指定 `service_tier`），兼顾响应速度与网关兼容性。
- **272K 定价边界**：默认使用 272K 窗口并在 `185,000` tokens 软轮换，避免触发 >272K 阶梯翻倍计费；确有单线程超大上下文需求时，可按需传入 `long_context: true` 开启 `1.05M` 上下文窗口。

</details>

---

## 快速安装

### 环境要求

- **Antigravity**（2.0 / IDE / CLI）· **Node.js `>= 18`** · **Codex CLI `>= 0.177`**（或 Codex Desktop），并在 `~/.codex/config.toml` 完成基础认证配置
- *可选*：`PATH` 中安装 `ffmpeg` / `ffprobe`（用于视频抽帧/音轨提取与非 WAV/MP3 音频转码）

### 克隆至 Antigravity 插件目录

```powershell
# Windows (PowerShell)
git clone https://github.com/WSDyi/codex-executor.git "$env:USERPROFILE\.gemini\config\plugins\codex-executor"
```

```bash
# macOS / Linux
git clone https://github.com/WSDyi/codex-executor.git ~/.gemini/config/plugins/codex-executor
```

无需任何构建步骤，Antigravity 会自动发现并加载 `rules/AGENTS.md`、`skills/codex-orchestrator/SKILL.md` 及 `codex-worker` MCP 服务。

### 运行端到端验证

```bash
cd ~/.gemini/config/plugins/codex-executor
npm test
```

---

## MCP 工具清单

| 工具 | 作用 |
| :--- | :--- |
| `codex_exec` | 在工作区缓存车道执行受围栏约束的工单（支持 `allowed_paths`、`forbidden_paths`、`images`/`image_detail`、`audios`、`videos`、`web_search`、`long_context`、`profile`、`lane`、`async`） |
| `codex_batch_exec` | 并行调度最多 6 项独立工单（最大并发 4），启动前强制校验写白名单互不重叠 |
| `codex_resume` | 向已有 `thread_id` 发送续作或修复指令，保持完全一致的缓存前缀参数 |
| `codex_fork` | 按 `thread_id` 或 `source_lane` 分叉出独立新线程（可选绑定 `target_lane`），共享热 KV 缓存且不污染原车道 |
| `codex_job_status` | 查询任务实时进度（支持 `wait_sec` 长轮询）或获取完整 `guard_audit`、`observed_evidence`、`continuation` 与 `cache_metrics` |
| `codex_job_cancel` | 立即终止运行中的 Codex Worker 进程树 |
| `codex_cache_manage` | 查看（`status`）、重置（`reset`）或清理（`prune`）工作区持久缓存车道 |
| `codex_health` | 检查 Codex 二进制自动发现、CLI 版本、目录增强状态、`ffmpeg`/`ffprobe` 就绪度及活跃车道 |

---

<details>
<summary><strong>环境变量配置（<code>mcp_config.json</code>）</strong></summary>

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `CODEX_DEFAULT_MODEL` | `gpt-6.3-astra` | 默认 Codex 模型标识 |
| `CODEX_DEFAULT_REASONING_EFFORT` | `medium` | 默认思考强度（`low` / `medium` / `high` / `xhigh` / `max` / `ultra`） |
| `CODEX_DEFAULT_WEB_SEARCH` | `disabled` | 默认联网搜索模式（`disabled` / `cached` / `indexed` / `live`） |
| `CODEX_DEFAULT_VERBOSITY` | `low` | 默认模型输出详略度（`low` / `medium` / `high`） |
| `CODEX_AUTO_ROTATE_TOKENS` | `185000` | 标准上下文窗口的软轮换阈值 |
| `CODEX_LANE_IDLE_MINUTES` | `45` | 热缓存车道空闲过期时间（分钟） |
| `CODEX_LANE_RETENTION_HOURS` | `24` | `lanes.json` 自动清理过期记录的保留时长（小时） |
| `CODEX_MAX_STORED_JOBS` | `200` | 磁盘保留的最大历史任务日志组数 |
| `CODEX_DEFAULT_MAX_COMMANDS` | `120` | 单任务默认软 Shell 命令预算 |
| `CODEX_BIN` | *（自动发现）* | 可选：显式指定 `codex` 可执行文件路径 |

</details>

---

<div align="center">
  <sub>MIT License · <a href="https://github.com/WSDyi">WSDyi</a></sub>
</div>
