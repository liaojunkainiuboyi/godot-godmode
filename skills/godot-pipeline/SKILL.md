---
name: godot-pipeline
description: Use Godot Godmode MCP for reversible scene edits, multi-instance replay, visual regression, live debugging, and asset or export validation in Godot 4.
---

# Godot Pipeline

Use the relevant workflow only. Bind calls to the target project and each runtime to its named instance.

## Reversible edits
Check the active scene and unsaved changes. Record affected node paths, owners, properties and signal connections. Group related edits in an undoable transaction where supported. Read back the subtree before saving. On timeout, inspect state before retrying and reuse the original idempotency key where supported. Verify persistence by reopening a saved copy.

## Reproduce a gameplay failure
1. Record instance names, PIDs and reuse flags. Start peers from a common scene and seed. Wait for all peers to be ready.
2. Pause and advance by physics ticks. Record paired input presses and releases. Bound each wait by a tick limit. Compare peer state at checkpoints to find the first divergence.
3. Replay from a clean launch if snapshots omit timers, RNG or network state. Assert the failing behavior before and after the fix. Release held inputs and stop only instances created for this test.

## Diagnose a regression
- Visuals — Match camera, viewport size, renderer and tick. Let temporal effects settle in a rendered session. Check dimensions and luminance, then inspect the baseline, capture and diff before accepting a change.
- Hitches — Warm up first. Profile the same input interval across runs. Correlate slow frames with events and logs.
- Scripts — Check syntax, reload GDScript with state preserved, then repeat from a cold start to expose initialization bugs. For breakpoints, verify the debugger target and source mapping. Detach from borrowed sessions.

## Validate an asset or build
Audit the exported GLB for scale, meshes, bones, morphs and textures. Reimport into a test scene and exercise an animation. For releases, launch the exported artifact outside the editor and verify startup, resource loading and a representative interaction.
