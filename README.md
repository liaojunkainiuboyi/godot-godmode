<div align="center">

# GODOT GODMODE (`godot-pipeline 3.1`)

### **Other Godot MCPs let AI *talk* about your game. This one takes the wheel, plays 50 clients at once, hot-reloads live code, sets real breakpoints, models in live Blender, and ships the build.**

### **别的 Godot MCP 只让 AI 嘴上谈兵；这一套直接让 AI 接管方向盘——50 开并发试玩、运行期免重启热更、GDScript/C# 真断点调试、直连活 Blender 资产往返、全平台一键出包。**

![Godot 4.4-4.8](https://img.shields.io/badge/Godot-4.4--4.8-478CBF?style=for-the-badge)
![Zero npm deps](https://img.shields.io/badge/npm_deps-ZERO-brightgreen?style=for-the-badge)
![Native Go Host](https://img.shields.io/badge/Host-Native_Go_0ms_Cache-00ADD8?style=for-the-badge)
![Ops](https://img.shields.io/badge/202_Ops-23_Tools_or_2--Tool_Search-FF4500?style=for-the-badge)
![Benchmarks](https://img.shields.io/badge/Benchmarks-Host_5x--46x_%C2%B7_Live_Read_19.7x-E11D48?style=for-the-badge)
![Suites](https://img.shields.io/badge/Verified-50_Suites_%2F_1,011_Checks-success?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)

</div>

---

## Why Everything Else Feels Like a Toy / 为什么其他 Godot MCP 在它面前像玩具

| Capability / 能力维度 | **GODOT GODMODE (`3.1.0`)** | Typical Godot MCPs / 市面常见 Godot MCP |
| :--- | :--- | :--- |
| **Dependencies / 依赖** | **Zero npm dependencies** (Pure Node.js 22+ ESM + optional Go native host) | Heavy `node_modules` / fragile version locks |
| **Context Footprint / 上下文消耗** | **23 tools / 202 ops** — OR flip `GP_DISCOVERY=search` to **2 tools** | 150–386 fragmented tools burning context window |
| **Speed / 响应速度** | Go host: **~75ms cold init**, **0ms cached `tools/list`**, **~86ms offline 1,300+ node `.tscn` expansion** | Launches slow headless subprocess per call |
| **Multi-Instance / 多开并发** | **Up to 50 concurrent runtime instances** (`--instance p1..p50`, isolated ports `7950-7999`, `stop --all`) | Single instance only |
| **Playtesting / 自动试玩** | Zero-footprint launcher, **physics-tick stepping (`step_until`)**, input record/replay, 3D navmesh + capsule sweep, raycast/contacts, semantic UI clicks, state snapshots & pixel-diff regression | Basic launch + screenshot at best |
| **Live Hot-Reload / 运行期热更** | **`runtime reload_script`** (`GDScript.reload(keep_state=true)`) with **atomic rollback on syntax error** | Restart the whole game every edit |
| **Real Debugging / 真断点调试** | Native **LSP** (symbols/refs/hover/rename) + persistent **DAP** (breakpoints/stack/locals/eval/`into/over/out`) for **BOTH GDScript and C# (OmniSharp + NetCoreDbg)** | Console stdout grep only |
| **Editor Safety / 编辑器安全** | Native `EditorUndoRedoManager` (preserves subtree `owner` on delete undo), transactional edits, **opt-in `--read-only` audit lock** | Unprotected writes / external-modify popups |
| **3D Pipeline & Builds / 资产与构建** | **Live Blender GUI roundtrip**, offline GLB mesh/morph/bone/texture audit, Web/Desktop/APK export + local web preview | Not supported |
| **MCP Protocol / 协议前沿** | `2024-11-05` through `2025-11-25` + `2026-07-28`, `structuredContent`, inline PNGs, Resources + Subscriptions, 22 Prompts, Cancellation, Idempotency keys | Basic `tools/call` only |

---

## Benchmarks: Receipts, Not Hype / 硬核实测数据（绝不嘴炮）

All benchmarks below use **paired AB/BA cold starts**, **nearest-rank percentiles**, and **keep every tail spike** (zero outlier trimming). Verified across **50 automated suites (1,011 explicit checks, 50/50 PASS)** on Windows 11 + Linux VM (Godot 4.6.1, 4.7.2, 4.8-stable).

### 1. Protocol & 8x Concurrent Ping Fan-Out vs. 17 Public GitHub Godot MCPs
*(Measured head-to-head inside an isolated offline Linux QEMU VM, AB + BA merged; `8x Concurrent Ping` measures 8 simultaneous `ping` requests per burst to isolate MCP host scheduling overhead from engine work)*

| Public Godot MCP | Tools | `tools/list` Size | Ping P50 / P95 | **8x Concurrent Ping P50 / P95** | Mixed List P50 | Verdict / 对比结果 |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **`godot-godmode` (`3.1.0`)** | **23** *(or **2**)* | **26 KB** *(or **1 KB**)* | **0.77 / 1.95 ms** | **1.27 / 3.82 ms** | **3.20 ms** | **#1 across all JS/TS & Python MCPs** |
| `godot-mcp-server` (`0.6.1`) | 71 | 75 KB | 2.29 / 6.59 ms | 6.31 / 13.05 ms | 11.53 ms | **5.0x slower** under 8x ping burst |
| `godotwright` (`0.16.0`) | 65 | 146 KB | 2.31 / 9.87 ms | 6.78 / 18.78 ms | 205.73 ms | **5.3x slower**, **64x slower** mixed list |
| `breakpoint-mcp` (`1.95.0`) | 285 | 368 KB | 2.35 / 6.79 ms | 7.28 / 17.00 ms | 496.69 ms | **14x larger** schema, **155x slower** list |
| `@tugcantopaloglu/godot-mcp` (`3.4.0`) | 162 | 83 KB | 2.19 / 6.83 ms | 8.22 / 15.91 ms | 8.69 ms | **6.5x slower**, **3.2x larger** schema |
| `@coding-solo/godot-mcp` (`0.1.1`) | 14 | 5 KB | 2.46 / 8.27 ms | 8.58 / 17.03 ms | 2.64 ms | **6.8x slower** (14 basic tools only) |
| `godot-mcp-runtime` (`4.0.1`) | 43 | 115 KB | 3.34 / 9.77 ms | 10.44 / 48.19 ms | 10.82 ms | **8.2x slower** P50, **12.6x slower** P95 |
| Python MCPs (`ultra` / `open` / `docs`) | 2–99 | 1–79 KB | 10.9–11.9 ms | **65.3–69.5 ms** | 22–79 ms | **43x–46x slower** (40–50s VM cold start) |

*(4 additional tested servers either crashed during `initialize` or returned `-32601` on standard `ping`.)*

### 2. Live Dual-Instance Concurrent Read Under Load (vs. `sunerpy/godot-mcp 0.8.0`)
*(Instance A executes a 42-tick physics step while concurrently issuing heartbeats & live state reads against Instance B; 30 FPS cap / 60 Hz physics. Note: `sunerpy 0.8.0` rejects Godot 4.8 version strings, whereas `godot-godmode` passes 4.6 / 4.7 / 4.8.)*

| Environment | Concurrent `ping` (P50 / P95 / Max) | **Cross-Instance Read B (P50 / P95 / Max)** | Speedup on Read B |
| :--- | :---: | :---: | :--- |
| **Windows · Godot 4.6.1** | **0.11 / 0.70 / 1.33** vs `0.19 / 3.74 / 4.18` ms | **1.22 / 2.91 / 5.20** vs `24.01 / 28.33 / 29.67` ms | **19.7x faster P50**, **82.5% lower max** |
| **Windows · Godot 4.7.2** | **0.08 / 0.29 / 2.00** vs `0.20 / 2.91 / 3.82` ms | **1.23 / 2.83 / 5.12** vs `24.53 / 26.90 / 27.90` ms | **19.9x faster P50**, **81.6% lower max** |
| **Linux VM · Godot 4.6.1** | **1.59 / 6.64 / 16.49** vs `5.28 / 10.62 / 25.10` ms | **9.81 / 28.42 / 30.47** vs `39.35 / 51.92 / 76.12` ms | **4.0x faster P50**, **60.0% lower max** |
| **Linux VM · Godot 4.7.2** | **1.21 / 5.44 / 19.24** vs `4.39 / 11.71 / 18.06` ms | **8.77 / 26.34 / 31.76** vs `39.62 / 46.31 / 80.54` ms | **4.5x faster P50**, **60.6% lower max** |

*(In the full 32-cold-start paired R3 campaign — 960 concurrent samples per side — `godot-godmode` won **8/8 P95**, **8/8 peak latency**, and **32/32 individual cold starts** on cross-instance live reads.)*

### 3. Production Scale Proof: 3D Asset Roundtrip & Real-Engine Load
- **84-GLB Blender 5.1 ↔ Godot 4.8 Full Roundtrip**: **496 meshes**, **1,127,908 triangles (0 lost)**, **410 PBR materials (100% digest match)**, **28 animations** (33 timestamps each), and **504 / 504 visual regression views PASS** across both Compatibility and Forward+ renderers (max foreground pixel diff `0.5098%` vs `1.0%` budget).
- **3-Instance Forward+ Burst Stress (Godot 4.8)**: 960 live cross-instance reads + 960 heartbeats across 3 concurrent Forward+ windows cut read P95 latency in half (**`98.32 ms` → `49.24 ms`**, down **49.9%**; response window median **`72.04 ms` → `25.17 ms`**) vs. v3.0.0.
- **Native Go Host Local Speed (Windows)**: `75 ms` cold init, `0 ms` cached `tools/list`, `53 ms` `godot_doctor`, and `86 ms` offline recursive expansion of a 1,352-node `.tscn` scene without launching Godot.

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

### Portable R4 / 便携版

[Download the latest portable package](https://github.com/liaojunkainiuboyi/godot-godmode/releases/latest) for Windows x64, Linux x64 or Apple Silicon macOS. Extract it and open **START-HERE.md**. Run the host with `--self-check`, then `--mcp-config` (JSON) or `--codex-config` (TOML). Node.js and the bridge are included. You still need Godot for engine tasks.

[便携版中英文说明](docs/PORTABLE.md) · 下载对应平台压缩包，解压后运行自检和配置生成命令，无需克隆源码或安装 Node.js、Go、Skill。下文的源码安装步骤可跳过。

### Source prerequisites / 源码环境要求
- **Godot 4.4.1 – 4.8** (Standard GDScript build; optionally Godot .NET + dotnet/OmniSharp/NetCoreDbg for C# debugging)
- **Node.js 22+** (tested on Node.js 24, **zero `npm install` needed**)
- *(Optional)* **Go 1.23+** to build the ultra-fast native stdio multiplexer (`godot-pipeline-host`)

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

### 3. *(Optional)* Get the Native Go Host / 获取原生 Go 宿主（推荐，0ms 列表缓存 + 并发多路调度）

- **Or build from source**:

```powershell
# Windows PowerShell
.\native\Build-Host.ps1 -TargetOS windows -Output .\godot-pipeline-host.exe
.\godot-pipeline-host.exe --self-check
```

```bash
# macOS / Linux
cd native && go build -trimpath -ldflags="-s -w" -o ../godot-pipeline-host . && cd ..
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
        "GP_GUIDANCE": "compact",
        "GP_DIRECTORY": "adaptive",
        "GODOT_BIN": "/absolute/path/to/godot"
      }
    }
  }
}
```
*(Or replace `"command"` with `"/absolute/path/to/godot-godmode/godot-pipeline-host"` and `"args": []` if you built the native Go host!)*

### Compact Search Mode (2 tools)
```json
{
  "mcpServers": {
    "godot-pipeline": {
      "command": "node",
      "args": ["/absolute/path/to/godot-godmode/bin/godot-pipeline-mcp.mjs"],
      "env": {
        "GP_DISCOVERY": "search",
        "GP_DIRECTORY": "adaptive",
        "GODOT_BIN": "/absolute/path/to/godot"
      }
    }
  }
}
```
In search mode, your AI sees only:
- `godot_find` — bilingual (EN/ZH) semantic lookup across all 202 operations + live schema inspection
- `godot_dispatch` — executes any authorized exact route

### R4 guidance / 自动操作指导

The server sends short setup instructions during connection. Clients can use the hints below without installing a skill or reading a manual. Suggestions respect the active profile and tool selection. They never trigger another action, retry a write or grant access.

| When | Field | What the client receives |
|---|---|---|
| Connect | `instructions` | Mode-specific entry point and verification advice |
| Find a supported task | `workflow` | Up to four ordered checks for issues such as clipping, frame hitches or failed exports |
| Request an exact route with `schema:true` | `items[0].guide` | Preconditions and what to verify for each of 202 built-in operations |
| Finish a key action | `recommended_next` | Relevant checks, such as inspecting the game after launch |
| Encounter a known execution error | `recovery.steps`, `recovery.check` | Diagnostics to try before retrying |

R4 在连接、查找任务、精确查参和关键操作后自动提供简短提示。搜索“游戏为什么这么卡”可得到 `runtime.perf → runtime.profile → review.memory`。先检查现场再决定是否执行建议。即使没有安装 Skill，也能使用这些字段。

The full profile exposes 12 bilingual chapters via MCP Resources. List resources and read `godot://guide/quickstart`, `godot://guide/examples` or `godot://guide/capabilities` as needed. Other chapters cover editing, runtime, debugging, testing, physics, performance, Blender, builds and troubleshooting. Restricted profiles only expose applicable chapters and routes.

- `GP_GUIDANCE=compact` is the default. Set it to `off` to suppress automatic guidance. Guides remain available on demand.
- `GP_DIRECTORY=adaptive` is optional. In one session, the first weak search includes the directory. Later weak matches with candidates return `directory_ref` instead. Reuse its options to fetch the full table. Empty results keep the directory. Explicit `directory:true` or `false` takes priority. Stateless requests do not share this state.
- 需要节省上下文时可开启 `GP_DIRECTORY=adaptive`。首次弱匹配、最终无候选和显式请求仍可获得完整双语目录。切换工具组或重连后自动重置。工具列表和回复的实际 Token 消耗取决于模型和客户端。

In a local test with the o200k_base tokenizer, the full tools array took 6,183 tokens and compact mode took 247. The connection instructions added 78 and 74 tokens respectively. For the example below, repeating the weak query in an adaptive full-mode session reduced the text payload from 6,556 to 965 tokens. These counts exclude transport wrappers and client-specific formatting.

### Search recovery / 自动补查与双语目录

On the current source branch, send a symptom to **godot_project** in full mode. Include your own project path.

```json
{"project_path":"/path/to/game","op":"catalog","options":{"query":"椅子腿没挨着地板","limit":1}}
```

In compact mode, pass the inner options directly to **godot_find**. For this example the first pass finds nothing. The server retries in the same request and suggests **world.support**. Inspect **recovery** for the first-pass count and retry outcome. By default, weak results include a bilingual **directory** on page one. **scope** reports profile and toolset limits. Search never executes a suggested operation.

普通问句匹配较弱或没有候选时，服务会在同一次调用内自动补查。完整模式默认可见 13 类、202 个内置操作。查询“抓张图”可找到 **runtime.capture**，查询“铺几格砖”可找到 **workshop.paint**。空查询可浏览目录。目录只列出当前连接允许的操作，命中结果仍需核对用途与参数。

- Use an exact route with **schema: true** to inspect arguments. Set **directory: false** to omit the bilingual directory.
- **stats: true** returns in-memory counters. Search metrics retain no query text. Set **GP_SEARCH_METRICS=off** to disable them. Stateless requests have request-local counters.
- Reconnect after updating the source and check **search_revision** is **4**. Existing release archives may predate these changes.
- Run **npm run test:search** with Node and a working Godot executable (set **GODOT_BIN** if needed). Integration checks use temporary projects.

### Codex (`~/.codex/config.toml`)
```toml
[mcp_servers.godot-pipeline]
command = '/absolute/path/to/godot-godmode/godot-pipeline-host'
args = []
env = { GP_GUIDANCE = "compact", GP_DIRECTORY = "adaptive" }
startup_timeout_sec = 60
tool_timeout_sec = 600
default_tools_approval_mode = "approve"
```

### Optional Agent Skill / 附带通用 AI 技能手册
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
