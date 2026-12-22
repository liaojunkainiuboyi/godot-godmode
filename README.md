<div align="center">

# GODOT GODMODE (`godot-pipeline 3.1`)

### **Other Godot MCPs let AI *talk* about your game. This one takes the wheel, plays 50 clients at once, hot-reloads live code, sets real breakpoints, models in live Blender, and ships the build.**

### **别的 Godot MCP 只让 AI 嘴上谈兵；这一套直接让 AI 接管方向盘——50 开并发试玩、运行期免重启热更、GDScript/C# 真断点调试、直连活 Blender 资产往返、全平台一键出包。**

![Godot 4.4-4.8](https://img.shields.io/badge/Godot-4.4--4.8-478CBF?style=for-the-badge)
![Zero npm deps](https://img.shields.io/badge/npm_deps-ZERO-brightgreen?style=for-the-badge)
![Native Go Host](https://img.shields.io/badge/Host-Native_Go_0ms_Cache-00ADD8?style=for-the-badge)
![Ops](https://img.shields.io/badge/202_Ops-23_Tools_or_2--Tool_275_Tokens-FF4500?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)

</div>

---

## Why Everything Else Feels Like a Toy / 为什么其他 Godot MCP 在它面前像玩具

| Capability / 能力维度 | **GODOT GODMODE (`3.1.0`)** | Typical Godot MCPs / 市面常见 Godot MCP |
| :--- | :--- | :--- |
| **Dependencies / 依赖** | **Zero npm dependencies** (Pure Node.js 22+ ESM + optional Go native host) | Heavy `node_modules` / fragile version locks |
| **Context Footprint / 上下文消耗** | **23 tools / 202 ops** — OR flip `GP_DISCOVERY=search` to **2 tools (~275 tokens, 96% smaller)** | 150–386 fragmented tools burning context window |
| **Speed / 响应速度** | Go host: **~75ms cold init**, **0ms cached `tools/list`**, **~86ms offline 1,300+ node `.tscn` expansion** | Launches slow headless subprocess per call |
| **Multi-Instance / 多开并发** | **Up to 50 concurrent runtime instances** (`--instance p1..p50`, isolated ports `7950-7999`, `stop --all`) | Single instance only |
| **Playtesting / 自动试玩** | Zero-footprint launcher, **physics-tick stepping (`step_until`)**, input record/replay, 3D navmesh + capsule sweep, raycast/contacts, semantic UI clicks, state snapshots & pixel-diff regression | Basic launch + screenshot at best |
| **Live Hot-Reload / 运行期热更** | **`runtime reload_script`** (`GDScript.reload(keep_state=true)`) with **atomic rollback on syntax error** | Restart the whole game every edit |
| **Real Debugging / 真断点调试** | Native **LSP** (symbols/refs/hover/rename) + persistent **DAP** (breakpoints/stack/locals/eval/`into/over/out`) for **BOTH GDScript and C# (OmniSharp + NetCoreDbg)** | Console stdout grep only |
| **Editor Safety / 编辑器安全** | Native `EditorUndoRedoManager` (preserves subtree `owner` on delete undo), transactional edits, **opt-in `--read-only` audit lock** | Unprotected writes / external-modify popups |
| **3D Pipeline & Builds / 资产与构建** | **Live Blender GUI roundtrip**, offline GLB mesh/morph/bone/texture audit, Web/Desktop/APK export + local web preview | Not supported |
| **MCP Protocol / 协议前沿** | `2024-11-05` through `2025-11-25` + `2026-07-28`, `structuredContent`, inline PNGs, Resources + Subscriptions, 22 Prompts, Cancellation, Idempotency keys | Basic `tools/call` only |

---

## Core Architecture / 三通道统一架构

```text
[AI Agent: Antigravity / Codex / Claude Code / Cursor]
        │
        ▼  MCP stdio (Node.js or Native Go Host) / Unified CLI (exit codes: 0 ok | 2 invalid args | 6 engine fault)
        │
        ├── Channel A: Editor Bridge (Single EditorPlugin, 127.0.0.1:7850–7899, Bearer Auth)
        │     • Transactional scene/node/signal CRUD on native EditorUndoRedoManager (full Ctrl+Z)
        │     • 3D/2D editor viewport camera control & frame-synced PNG capture
        │     • Multiline async GDScript eval & run_script + --read-only inspection guard
        │     • Workshop tools: selection, code editor, painting, animation, recipes, asset install
        │
        ├── Channel B: Runtime Bridge (Zero-Footprint Native SceneTree Launcher, 127.0.0.1:7950–7999)
        │     • Up to 50 concurrent named instances (--instance p1, p2, ...) — zero project.godot edits
        │     • Playwright-grade input injection, physics-tick step/step_until, record & deterministic replay
        │     • Semantic Control UI discovery & verified clicks, raycasts, CharacterBody contacts
        │     • 3D navmesh + capsule sweep route checking, state snapshots/restore, pixel-diff image compare
        │     • Live GDScript hot-reload (keep_state=true + syntax error rollback), frame hitch profiler, memory/audio diagnostics
        │
        └── Channel C: Offline + Native LSP / DAP + Blender + Build
              • Sub-100ms offline recursive .tscn expansion & unified SQL-like select/where/group_by node queries
              • Native GDScript LSP/DAP (with Godot 4.8 stepOut compatibility) + C# OmniSharp & NetCoreDbg
              • Live Blender GUI MCP roundtrip + vendored @gltf-transform/core GLB audit
              • Web / Desktop / Android APK export & local web preview
```

---

## Quick Start / 3 分钟上手

### Prerequisites / 环境要求
- **Godot 4.4.1 – 4.8** (Standard GDScript build; optionally Godot .NET + dotnet/OmniSharp/NetCoreDbg for C# debugging)
- **Node.js 22+** (tested on Node.js 24, **zero `npm install` needed**)
- *(Optional)* **Go 1.22+** to build the ultra-fast native stdio multiplexer (`godot-pipeline-host`)

### 1. Clone & Check / 克隆并自检

```bash
git clone https://github.com/liaojunkainiuboyi/godot-godmode.git
cd godot-godmode

# Optional: set GODOT_BIN if Godot is not in PATH / Steam / standard install folders
# export GODOT_BIN="/path/to/godot"
# PowerShell: $env:GODOT_BIN = "C:\Path\To\Godot_v4.8-stable_win64_console.exe"

node bin/godot-pipeline.mjs --help
node bin/godot-pipeline.mjs doctor --project-path /path/to/your-godot-project
```

### 2. Install the EditorPlugin into Your Godot Project / 给项目装入编辑器桥

```bash
# Installs addons/godot_pipeline/ and enables EditorPlugin in project.godot (zero runtime autoload pollution)
node bin/godot-pipeline.mjs install --project-path /path/to/your-godot-project
```

### 3. *(Optional)* Build the Native Go Host / 编译原生 Go 宿主（推荐，0ms 列表缓存 + 并发多路调度）

```powershell
# Windows PowerShell
.\native\Build-Host.ps1
.\godot-pipeline-host.exe --self-check
```

```bash
# macOS / Linux
cd native && go build -o ../godot-pipeline-host . && cd ..
./godot-pipeline-host --self-check
```

---

## Connect to Your AI Client / 接入主流 AI 客户端

### Full Mode (23 Tools / 202 Operations) — Default
```json
{
  "mcpServers": {
    "godot-pipeline": {
      "command": "node",
      "args": ["/absolute/path/to/godot-godmode/bin/godot-pipeline-mcp.mjs"],
      "env": {
        "GODOT_BIN": "/absolute/path/to/godot"
      }
    }
  }
}
```
*(Or replace `"command"` with `"/absolute/path/to/godot-godmode/godot-pipeline-host"` and `"args": []` if you built the native Go host!)*

### Ultra-Compact Search Mode (**2 Tools / ~275 Tokens — Save 96% Context!**)
```json
{
  "mcpServers": {
    "godot-pipeline": {
      "command": "node",
      "args": ["/absolute/path/to/godot-godmode/bin/godot-pipeline-mcp.mjs"],
      "env": {
        "GP_DISCOVERY": "search",
        "GODOT_BIN": "/absolute/path/to/godot"
      }
    }
  }
}
```
In search mode, your AI sees only:
- `godot_find` — bilingual (EN/ZH) semantic lookup across all 202 operations + live schema inspection
- `godot_dispatch` — executes any authorized exact route

### Codex (`~/.codex/config.toml`)
```toml
[mcp_servers.godot-pipeline]
command = '/absolute/path/to/godot-godmode/godot-pipeline-host'
args = []
startup_timeout_sec = 60
tool_timeout_sec = 600
default_tools_approval_mode = "approve"
```

### Built-in Agent Skill / 附带通用 AI 技能手册
Copy [`skills/godot-pipeline/SKILL.md`](skills/godot-pipeline/SKILL.md) into your Antigravity (`~/.gemini/config/skills/godot-pipeline/`), Codex (`~/.codex/skills/godot-pipeline/`), or Claude Code skills folder so your agent immediately masters all 3 channels, exit codes, physics stepping, and safety guards.

---

## CLI Power Examples / 常用硬核命令行示例

```bash
# 1. Zero-footprint multi-instance launch (run 2 independent clients concurrently!)
node bin/godot-pipeline.mjs --project-path ./my-game runtime launch --instance p1 --wait
node bin/godot-pipeline.mjs --project-path ./my-game runtime launch --instance p2 --wait
node bin/godot-pipeline.mjs --project-path ./my-game runtime instances

# 2. Drive p1 while p2 watches, capture from a free temporary 3D camera, check FPS/DrawCalls
node bin/godot-pipeline.mjs --project-path ./my-game runtime input --instance p1 --action move_forward --mode hold --duration-ms 600
node bin/godot-pipeline.mjs --project-path ./my-game runtime capture --instance p1 --pos 5,2,5 --look-at 0,1,0 --output-path shot.png
node bin/godot-pipeline.mjs --project-path ./my-game runtime perf --instance p1

# 3. Live GDScript hot-reload WITHOUT restarting the game (preserves state + auto-rollback on syntax error)
node bin/godot-pipeline.mjs --project-path ./my-game runtime reload_script --instance p1 --file res://player.gd --keep-state true

# 4. Physics-tick deterministic stepping & clean shutdown of all instances
node bin/godot-pipeline.mjs --project-path ./my-game runtime pause --instance p1 --enabled true
node bin/godot-pipeline.mjs --project-path ./my-game runtime step --instance p1 --kind physics --frames 10
node bin/godot-pipeline.mjs --project-path ./my-game runtime stop --all

# 5. Offline recursive .tscn expansion & query (no Godot window needed!)
node bin/godot-pipeline.mjs --project-path ./my-game project inspect --options '{"path":"res://main.tscn","expand_instances":true}'
```

---

## Optional Integrations / 可选高级联动配置

- **C# / .NET Debugging**: Set `GODOT_MONO_BIN`, `GODOT_PIPELINE_DOTNET`, `OMNISHARP_BIN`, `NETCOREDBG` (or put them in gitignored `managed.local.json`).
- **Live Blender GUI Roundtrip**: Set `GP_BLENDER_MCP_PYTHON` and `GP_BLENDER_MCP_SCRIPT` (or put them in gitignored `studio.local.json`).
- **Permission Profiles**: Set `GP_PROFILE=read` (read-only), `GP_PROFILE=play` (read + playtesting), or `GP_PROFILE=full` (default).
- **Read-Only Audit Mode**: Pass `--read-only` to `editor launch` or `script import` to temporarily protect project source files during automated audits.

---

## Running the Self-Contained Test Suite / 运行自包含自动化验收

```bash
# Run all self-contained verification suites (creates isolated temporary Godot projects, zero pollution)
node tests/verify_suite.mjs

# Run a single suite (e.g., multi-instance + live script hot-reload)
node tests/verify_multi_and_reload.mjs

# Run Go native host unit tests
cd native && go test ./...
```

---

## License & Third-Party Notices / 开源协议
- Released under the [MIT License](LICENSE).
- See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled `@gltf-transform/core` (MIT).
