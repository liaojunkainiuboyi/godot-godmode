# Benchmarks & Verification Methodology / 完整性能压测与方法论

This document provides the complete experimental protocol, full cross-project tables, multi-instance stress measurements, and honest disclosure of edge-case spikes behind the headline numbers in [README.md](../README.md).

本文档公开 [README.md](../README.md) 核心数据背后的完整实验方法学、全量横向实测明细与异常尖峰如实披露。

---

## 1. Methodology & Fairness Controls / 实验方法与公平性控制

- **Paired Alternating Cold Starts (ABBA / BAAB)**: Every head-to-head run alternates execution order (`AB`, `BA`, `BA`, `AB`) across fresh process starts to cancel warm-cache and OS scheduling drift.
- **No Outlier Trimming / 不剔除任何尖峰**: Every slow tail sample is preserved in the merged raw series. Percentiles use exact **nearest-rank** (`sorted[ceil(n * p) - 1]`) — never averaged across batches.
- **Identical Engine & Physics Clocks**: All live-game comparisons lock both sides to **30 FPS cap** and **60 Hz physics**, verifying exact deterministic tick advancement (1, 5, 10, and 42 ticks), re-pause invariants, and monotonic live values on every single iteration.
- **Isolated Environments**:
  - **Windows Native**: Windows 11 x64, Node.js `v24.21.0`, Godot `4.6.1`, `4.7.2`, and `4.8-stable` (Vulkan Forward+ & Compatibility).
  - **Linux VM**: Offline QEMU TCG x86_64 guest (2 vCPU, 2,304 MiB RAM), eliminating external network variance.
- **Full Regression Scale**: **50 automated suites / 1,011 explicit checks (50/50 PASS)** verified end-to-end.

---

## 2. Full 17-Server Public GitHub Godot MCP Comparison / 17 款公开竞品全量对比

Measured inside the identical offline Linux QEMU VM (AB + BA merged). Each server runs cold `initialize`, `tools/list`, sequential `ping`, **8x concurrent fan-out**, and **mixed `ping` + `tools/list`** bursts.

### A. JavaScript / TypeScript Servers (plus `godot-godmode` Native Go Host)

| Server | Version | Status | Tools | `tools/list` Bytes | Ping P50 / P95 (ms) | **8x Fan-Out P50 / P95 (ms)** | Mixed List P50 (ms) |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **`godot-godmode` (`godot-pipeline`)** | `3.1.0` | ✅ complete | **23** *(or 2)* | **26,160** *(or 1,044)* | **0.77 / 1.95** | **1.27 / 3.82** | **3.20** |
| `godot-mcp-server` | `0.6.1` | ✅ complete | 71 | 74,793 | 2.29 / 6.59 | 6.31 / 13.05 | 11.53 |
| `@ryanmazzolini/minimal-godot-mcp` | `0.1.9` | ✅ complete | 4 | 2,001 | 2.29 / 6.73 | 6.75 / 11.16 | 3.52 |
| `godotwright` | `0.16.0` | ✅ complete | 65 | 145,629 | 2.31 / 9.87 | 6.78 / 18.78 | 205.73 |
| `breakpoint-mcp` | `1.95.0` | ✅ complete | 285 | 367,597 | 2.35 / 6.79 | 7.28 / 17.00 | 496.69 |
| `@tugcantopaloglu/godot-mcp` | `3.4.0` | ✅ complete | 162 | 82,734 | 2.19 / 6.83 | 8.22 / 15.91 | 8.69 |
| `@coding-solo/godot-mcp` | `0.1.1` | ✅ complete | 14 | 5,013 | 2.46 / 8.27 | 8.58 / 17.03 | 2.64 |
| `@satelliteoflove/godot-mcp` | `4.3.0` | ✅ complete | 21 | 73,193 | 2.44 / 6.09 | 9.00 / 17.22 | 127.89 |
| `godot-mcp-enhanced` | `0.42.3` | ✅ complete | 27 | 76,638 | 2.89 / 6.60 | 9.04 / 16.30 | 23.26 |
| `godot-mcp-runtime` | `4.0.1` | ✅ complete | 43 | 114,887 | 3.34 / 9.77 | 10.44 / 48.19 | 10.82 |
| `funplay-godot-mcp` | `0.10.1` | ❌ failed at `ping` | 78 | — | — | — | — *(returned `-32601 Method not found: ping`)* |

### B. Python Servers (Same Linux QEMU VM, AB + BA merged)

| Server | Version | Status | Tools | `tools/list` Bytes | VM Startup (ms) | Ping P50 / P95 (ms) | **8x Fan-Out P50 / P95 (ms)** | Mixed List P50 (ms) |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **`godot-godmode` (`godot-pipeline`)** | `3.1.0` | ✅ complete | **23** | **26,160** | **1,399** | **0.76 / 2.05** | **1.50 / 4.02** | **3.76** |
| `nihilantropy-docs` | `0.1.0` | ✅ complete | 2 | 959 | 44,239 | 10.93 / 16.63 | 65.31 / 86.16 | 22.05 |
| `ultra-godot-mcp` | `3.1.0` | ✅ complete | 99 | 78,982 | 50,177 | 10.97 / 20.25 | 66.38 / 85.81 | 79.35 |
| `open-godot-mcp` | `0.1.10` | ✅ complete | 31 | 11,699 | 40,107 | 11.93 / 18.34 | 69.54 / 93.12 | 31.90 |
| `dokujaa-godot-mcp` | `git-6b50239e` | ❌ failed at `initialize` | — | — | — | — | — | — *(exited 1)* |
| `omni-godot-ai` | `5.0.45` | ❌ failed at `initialize` | — | — | — | — | — | — *(exited 1)* |
| `rufaty-godot-mcp` | `2.0.0` | ❌ failed at `initialize` | — | — | — | — | — | — *(exited 1)* |

### C. Context Footprint Modes (`godot-godmode` Native Go Host on Windows)

| Mode | Environment Variable | Exposed Tools | `tools/list` Payload | Est. Tokens | Cold Init | Cached `tools/list` |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **Full** (default) | *(none)* | 23 (202 ops) | 26,124 B | ~6,875 | 75 ms | **0 ms** |
| **Core Toolset** | `GP_TOOLSETS=core` | 4 | 4,957 B | ~1,304 | 80 ms | **0 ms** |
| **Ultra-Compact Search** | `GP_DISCOVERY=search` | **2** (`godot_find`, `godot_dispatch`) | **1,044 B** | **~275** (**-96%**) | 88 ms | **0 ms** |

---

## 3. Dual-Instance Live Game Concurrency vs. `sunerpy/godot-mcp 0.8.0`

Workload: Advance Instance B by 1 tick, then issue a **42-tick physics step on Instance A** while concurrently issuing **heartbeat `ping`** and **live cross-instance state reads on Instance B** — asserting that Read B always completes *before* Instance A finishes and returns the exact expected live state without double-stepping B.

*(Note: `sunerpy/godot-mcp 0.8.0` rejects Godot 4.8 version strings, so head-to-head runs use Godot `4.6.1` and `4.7.2`. `godot-godmode` additionally passes full suites on `4.8-stable`.)*

### A. Full 32-Cold-Start Paired Campaign (R3 — 2 Batches × 4 Environments, 960 Concurrent Samples / Side)

Values shown as **`godot-godmode` / `sunerpy`** in milliseconds:

| Environment | Task | Median (P50) | P95 | P99 | Peak (Max) | Peak Reduction | Cold-Start Wins |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows · 4.6.1 | Concurrent `ping` | 0.09 / 0.31 | 0.64 / 3.02 | 1.29 / 4.29 | 1.52 / 4.58 | **-66.8%** | 8 / 8 |
| Windows · 4.6.1 | **Concurrent Read B** | **1.39 / 24.73** | **2.95 / 27.87** | **3.41 / 28.88** | **12.16 / 30.07** | **-59.6%** | **8 / 8** |
| Windows · 4.7.2 | Concurrent `ping` | 0.14 / 0.33 | 1.14 / 2.46 | 2.06 / 3.67 | 2.50 / 3.92 | **-36.2%** | 7 / 8 |
| Windows · 4.7.2 | **Concurrent Read B** | **1.60 / 24.46** | **3.54 / 28.17** | **5.40 / 29.16** | **7.58 / 29.95** | **-74.7%** | **8 / 8** |
| Linux VM · 4.6.1 | Concurrent `ping` | 2.19 / 7.04 | 7.55 / 16.87 | 14.04 / 29.35 | 34.20 / 41.41 | **-17.4%** | 7 / 8 |
| Linux VM · 4.6.1 | **Concurrent Read B** | **17.82 / 53.61** | **30.48 / 81.32** | **47.05 / 88.44** | **53.19 / 91.93** | **-42.1%** | **8 / 8** |
| Linux VM · 4.7.2 | Concurrent `ping` | 2.28 / 7.34 | 8.11 / 15.66 | 19.71 / 22.07 | 22.95 / 35.37 | **-35.1%** | 4 / 8 |
| Linux VM · 4.7.2 | **Concurrent Read B** | **16.85 / 52.27** | **30.12 / 82.79** | **40.10 / 94.98** | **61.73 / 118.42** | **-47.9%** | **8 / 8** |

**R3 Summary**: **8 / 8 lower P95**, **8 / 8 lower Peak**, and **32 / 32 (100%) cold-start wins** on cross-instance live reads.

### B. Latest R4 Build Head-to-Head (Batch A — 480 Concurrent Samples / Side)

| Environment | Concurrent `ping` (P50 / P95 / Max) | **Concurrent Read B (P50 / P95 / Max)** |
| :--- | :---: | :---: |
| Windows · 4.6.1 | **0.11 / 0.70 / 1.33** vs `0.19 / 3.74 / 4.18` ms | **1.22 / 2.91 / 5.20** vs `24.01 / 28.33 / 29.67` ms |
| Windows · 4.7.2 | **0.08 / 0.29 / 2.00** vs `0.20 / 2.91 / 3.82` ms | **1.23 / 2.83 / 5.12** vs `24.53 / 26.90 / 27.90` ms |
| Linux VM · 4.6.1 | **1.59 / 6.64 / 16.49** vs `5.28 / 10.62 / 25.10` ms | **9.81 / 28.42 / 30.47** vs `39.35 / 51.92 / 76.12` ms |
| Linux VM · 4.7.2 | **1.21 / 5.44** / `19.24` vs `4.39 / 11.71` / **18.06** ms | **8.77 / 26.34 / 31.76** vs `39.62 / 46.31 / 80.54` ms |

*Transparent disclosure*: On Linux VM 4.7.2 (QEMU TCG), R4 had one single-sample `ping` tail spike (`19.24 ms` vs `18.06 ms`), while still beating `sunerpy` by **3.6x at P50** and **2.2x at P95**, and winning **7 / 8** peak metrics overall in R4 Batch A.

---

## 4. 3-Instance Forward+ Burst Stress & 3D Asset Roundtrip (Godot 4.8)

### A. 3-Instance Forward+ Burst (v3.1.0 vs. v3.0.0 — 3 Concurrent Forward+ Game Windows)
Workload: 3 independent Godot 4.8 Forward+ instances (distinct PIDs & ports). Instance A runs a 42-tick step while 4 heartbeats and 4 alternating live reads hit Instances B and C concurrently.

| Batch | Metric | v3.1.0 / v3.0.0 Median | v3.1.0 / v3.0.0 P95 | v3.1.0 / v3.0.0 P99 | v3.1.0 / v3.0.0 Peak | P95 Improvement |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| R3 (240 rounds · 960 reads + 960 pings) | `ping` | 0.18 / 0.54 ms | **0.80 / 2.25 ms** | 2.66 / 2.96 ms | **4.34 / 6.26 ms** | **-64.6%** |
| R3 (240 rounds · 960 reads + 960 pings) | Live Reads (B/C) | 4.01 / 5.21 ms | **49.24 / 98.32 ms** | **59.38 / 116.38 ms** | **90.41 / 127.48 ms** | **-49.9%** |
| R3 (240 rounds · 960 reads + 960 pings) | Full Round Window | **25.17 / 72.04 ms** | **54.57 / 114.56 ms** | **63.56 / 126.27 ms** | **90.51 / 127.64 ms** | **-52.4%** |
| R4 Batch A (120 rounds · 480 reads + 480 pings) | `ping` | 0.10 / 0.32 ms | **0.30 / 0.96 ms** | **0.47 / 1.77 ms** | **0.87 / 5.08 ms** | **-68.6%** |
| R4 Batch A (120 rounds · 480 reads + 480 pings) | Live Reads (B/C) | 2.80 / 2.93 ms | **23.51 / 39.78 ms** | **33.02 / 73.54 ms** | 139.99 / 83.58 ms* | **-40.9%** |

*\*Transparent disclosure*: In R4 Batch A, median/P95/P99 latencies dropped sharply again (`-40.9%` P95, `-55.1%` P99), with one single GPU/scheduler tail outlier (`139.99 ms`) under 3 concurrent Forward+ 3D windows.

### B. 84-Asset Live Blender 5.1 ↔ Godot 4.8 Production Roundtrip
- **Scope**: 84 production GLB assets, **496 meshes**, **1,127,908 triangles** (exact triangle count preserved), **410 PBR materials** (100% PBR digest parity), **470 embedded texture entries** (356 unique), **28 skeletal/morph animations** sampled at 33 timestamps each.
- **Visual Regression**: Front, back, and side 384×384 views rendered in Godot 4.8 under **both Compatibility and Forward+** — **504 / 504 views passed** (threshold: `<= 1.0%` foreground pixels with max channel diff `> 12`; highest measured diff across all 504 views: **`0.5098%`**).

---

## 5. Run Verification Locally / 本地复现测试

```bash
# Fast smoke tier (~20s, zero extra SDK or export-template dependencies)
npm test

# Full 38 self-contained suites (all run on isolated temporary Godot projects)
npm run test:full

# C# / OmniSharp / NetCoreDbg suite (optional, requires Godot .NET + dotnet)
npm run test:managed

# Native Go host unit tests
npm run test:go
```
