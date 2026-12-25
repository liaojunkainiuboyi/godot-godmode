---
name: godot-pipeline
description: Godot 4.4.1–4.8 unified CLI and MCP (`godot-godmode` / `godot-pipeline 3.1`) supporting live Editor control with native undo, up to 50x multi-instance Playwright-grade runtime playtesting, live GDScript hot-reload, physics-tick stepping/replay, offline .tscn queries, visual regression, live Blender GUI roundtrip, cross-platform builds, and GDScript/C# LSP & DAP debugging.
---

# Godot Pipeline 3.1 (Godot Godmode) Agent Guide

Choose the channel by task:
- **Offline / Headless CLI**: `script check`, `script import`, `project inspect` (recursive `.tscn` expansion & `select/where/group_by` queries without opening Godot).
- **Channel A — Live Editor (`7850–7899`)**: Scene/node/signal CRUD on native `EditorUndoRedoManager` (full `Ctrl+Z`), 3D/2D camera & viewport capture, `editor eval` / `run_script`, workshop tools, and opt-in `--read-only` inspection mode.
- **Channel B — Zero-Footprint Runtime (`7950–7999`)**: Launch via `runtime_launcher.tscn` (or fallback `-s runtime_bootstrap.gd`) with zero `project.godot` edits; supports up to 50 concurrent named instances (`--instance p1`, `p2`, ...), Playwright-grade input & physics-tick replay, semantic `Control` UI clicks, raycasts/contacts, 3D navmesh + capsule sweeps, named state snapshots, live GDScript hot-reload (`reload_script`, `keep_state=true` + syntax rollback), pixel-diff visual regression, and frame hitch profiling.
- **Channel C — Native LSP & DAP + Blender + Build**: GDScript LSP/DAP (including Godot 4.8 `stepOut` compatibility), C# OmniSharp + NetCoreDbg (`language="csharp"`), live Blender GUI roundtrip + GLB audit, and Web/Desktop/APK export & preview.

## Quick Verification & Discovery

1. Start every session by calling `godot_doctor` (pass `project_path` explicitly) and verifying `pipeline === "3.1.0"`.
2. In default full MCP mode (23 tools / 202 operations), search operations via `godot_project` (`op="catalog"`, `options={"query": "...", "schema": true, "limit": 5}`).
3. In ultra-compact search mode (`GP_DISCOVERY=search`, 2 tools / ~275 tokens), use `godot_find` to discover exact routes and schemas, then execute via `godot_dispatch`.
   - Search revision 4 automatically retries weak or empty natural-language queries. Read `items`, `recovery`, and the bilingual `directory` or its `directory_ref` on weak first pages. Check `scope` before drawing conclusions about missing operations. An empty query lists visible routes.
   - Inspect the exact route with `schema: true` before dispatch. Search never executes the operation or grants permissions.

   - Follow the relevant steps in `workflow` only when authorized. Inspect `guide.requires` and `guide.verify` on exact schemas. After an action, check `recommended_next` or diagnose failures with `recovery.steps` and `recovery.check`. Check state before repeating any write.
   - Read `godot://guide/quickstart` or `godot://guide/examples` for additional context when needed.
4. Always separate transport success (`ok: true`) from gameplay/audit assertions (`passed`, `checks`, `failures`, `issues`, `complete`).

## Strict CLI Exit Codes

| Exit Code | Meaning | Action |
| :--- | :--- | :--- |
| `0` | Success (`{"ok": true, ...}`) | Verify domain results (`ready`, displacement, pixel stats, `passed`). |
| `2` | `INVALID_ARGUMENT` (engine not called) | Fix CLI flags / JSON schema using `--help` or `--query`; never retry unchanged. |
| `6` | `BRIDGE_UNREACHABLE`, `COMPILATION_ERROR`, `RUNTIME_EXCEPTION`, `TIMEOUT`, `ENGINE_ERROR` | Read `errorCode`, `message`, `details`, and role logs before retrying. |

## MCP 23-Tool Reference

| Domain | Tools |
| :--- | :--- |
| Diagnostics & Static Check | `godot_doctor`, `godot_script_check` |
| Live Editor | `godot_editor_launch_or_status`, `godot_editor_scene_tree`, `godot_editor_mutate_node`, `godot_editor_capture`, `godot_editor_eval` |
| Multi-Instance Runtime | `godot_runtime_launch`, `godot_runtime_stop` (supports `all`), `godot_runtime_inspect` (`status`, `instances`, `tree`, `raycast`, `contacts`, `get_prop`, `set_prop`, `call`, `reload_script`, `watch_signal`, `events`, `perf`, `profile*`, `snapshot*`, `restore`, `wait`, `assert`, `test`, `logs`), `godot_runtime_input` (input + record/replay), `godot_runtime_ui`, `godot_runtime_time` (`pause`, `step`, `step_until`, `timescale`, `seed`), `godot_runtime_capture` (`capture`, `compare`), `godot_runtime_eval` |
| LSP & DAP Debugging | `godot_lsp_dap` (GDScript default; pass `language: "csharp"` for OmniSharp/NetCoreDbg) |
| Studio / 3.x Suites | `godot_project`, `godot_workshop`, `godot_world`, `godot_review`, `godot_blender`, `godot_build`, `godot_qa` |

## Key Safety & Engineering Rules

- **Read/Write vs `--read-only`**: Projects default to full read-write. Pass `--read-only` (or `read_only: true`) on `editor launch` / `script import` for zero-modification inspections.
- **Multi-Instance Isolation**: Pass `--instance <name>` (1–32 chars `[A-Za-z0-9_-]`; reserved: `default`, `launch`, `*_launch`) to run concurrent clients on independent ports (`7950–7999`). Use `runtime instances` to inspect and `runtime stop --all` to clean up.
- **Visual Verification**: Headless mode cannot render real viewports. Always verify `width`, `height`, `mean_luma`, `non_zero_ratio`, and inspect captured PNGs directly; increase `settle_frames` if Forward+ GI/TAA needs extra frames after switching cameras.
- **Idempotency & Cancellation**: Pass `idempotency_key` on single side-effecting bridge calls when retrying safely. In long async `eval` scripts, check `if not await wait_frames(n): return` / `is_cancelled()` to honor MCP `notifications/cancelled`.
- **Clean Shutdown**: Only stop instances launched by your session (`reused: true` belongs to an existing session). Verify zero leftover Godot processes when finished.
