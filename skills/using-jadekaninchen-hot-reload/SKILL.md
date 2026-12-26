---
name: using-jadekaninchen-hot-reload
description: Use when iterating on Jadekaninchen desktop UI or Rust/Rune code under apps/jadekaninchen, starting or troubleshooting rune dev hot reload or watch-and-restart, seeing silent exits or daemon recovery dialogs during dev runs, editing daemon TypeScript alongside Rust views, or updating Jadekaninchen Cargo dependencies.
---

# Using Jadekaninchen Hot Reload

## Overview

Jadekaninchen (`apps/jadekaninchen`) is a virtual Cargo workspace whose Rust/Rune shell (`apps/desktop`) supervises a separate Node.js TypeScript daemon (`apps/daemon`). Always launch dev loops through `pnpm run dev*` (wrapping `apps/desktop/scripts/dev-hot.mjs`) and follow the platform, single-instance, daemon, and license-notice rules below.

## Mode Selection

```dot
digraph hot_reload_mode {
    "Static UI check only?" [shape=diamond];
    "On Windows?" [shape=diamond];
    "Patched/tested dx ready?" [shape=diamond];
    "Headless --scene" [shape=box];
    "pnpm run dev:hot" [shape=box];
    "pnpm run dev (auto/restart)" [shape=box];

    "Static UI check only?" -> "Headless --scene" [label="yes"];
    "Static UI check only?" -> "On Windows?" [label="no"];
    "On Windows?" -> "Patched/tested dx ready?" [label="yes"];
    "On Windows?" -> "pnpm run dev (auto/restart)" [label="no (auto uses hot if dx 0.7.10 installed)"];
    "Patched/tested dx ready?" -> "pnpm run dev:hot" [label="yes"];
    "Patched/tested dx ready?" -> "pnpm run dev (auto/restart)" [label="no"];
}
```

## Quick Reference

All commands below assume working directory `apps/jadekaninchen/` (or prefix pnpm commands with `pnpm --dir apps/jadekaninchen`):

| Goal | Command | Notes |
| --- | --- | --- |
| One-time CLI install | `cargo install --git https://github.com/anomalyco/rune --rev c43facd477adbae0c5ea95717e046e9df0780620 rune-cli --locked` | Must match pinned Rune rev in `apps/desktop/Cargo.toml` |
| Optional `dx` install (`--mode hot`) | `cargo install dioxus-cli --version 0.7.10 --locked` | Ignore Deno's `dx`; verify `dx --version` reports `dioxus` |
| Environment check | `pnpm run dev:doctor` | Verifies `rustc`, `cargo`, `dx`, `rune.toml`, and Rune pins |
| Default dev loop | `pnpm run dev` | macOS/Linux: `hot` if `dx 0.7.10` ready; Windows: `restart` |
| Explicit live fn-body patch | `pnpm run dev:hot` | Required on Windows (stock `dx 0.7.10` has known Windows patching bugs; fails if `dx` missing). Override with `$env:RUNE_DX="C:\path\to\dx.exe"` (full exe path) or `$env:RUNE_DX_UNPINNED="1"` |
| Explicit watch-and-restart | `pnpm run dev:restart` | Automatic `cargo run` rebuild on save |
| Force TS rebuild before launch | `pnpm run dev -- --build-headless` | Wrapper flags (`--build-headless`, `--skip-headless`) work before or alongside app flags |
| Watch TypeScript daemon | `pnpm run dev:headless` | Second terminal; still requires restarting `pnpm run dev*` so Node loads new JS |
| Static UI snapshot (no `dx` needed) | `cargo run --manifest-path Cargo.toml --bin jadekaninchen -- --scene overview --snap target/overview.png` | Skips `single_instance` and daemon; scene names live in `apps/desktop/src/app.rs` (`AppSpec::scenes`) |
| Live headless UI snapshot (`--mode hot`) | `pnpm run dev:hot -- --scene overview --snap-on-patch target/out.png` | `dev-hot.mjs` auto-routes `--scene`/`--snap*`/`--tree`/`--hot-control` after `--` |

## Live-Patch vs Full-Restart Boundary (`--mode hot`)

`apps/desktop/rune.toml` sets `patch = ["src/**/*.rs"]` and `bin = "jadekaninchen"`.

| Patches Live (No Restart) | Triggers Auto-Restart (Daemon Restarts Too) |
| --- | --- |
| Existing free function bodies (except `main`) and inherent `impl` method bodies | Adding/removing functions or changing signatures, visibility, attributes, or generics |
| Modifying event handler closures, layout/style props, UI tree branches, i18n keys, safe macros (`format!`, `vec!`, `matches!`) | Editing top-level `use` imports (tip: write `crate::theme::X` inline while iterating to avoid restart) |
| Value-only edits to existing `const` not used in layout, types, discriminants, `const fn`, or `static` | Changing `struct`/`enum`/`trait`/`static`/`mod`, adding/deleting files, editing `Cargo.toml` or `assets/` |
| Syntax error mid-save: pauses (`WaitForSyntax`) without restarting | Any save in `--mode restart` (Windows default) |

## Non-Negotiable Pitfalls & Fixes

1. **Virtual workspace manifest**: Never run bare `rune dev` / `rune doctor` in `apps/jadekaninchen/`. Root `Cargo.toml` has no `[package]`. Use `pnpm run dev*` or pass `--manifest-path apps/desktop/Cargo.toml`.
2. **Never enable `--cdylib` on pinned Rune `c43facd`**: Adding `crate-type = ["cdylib"]` and `[package.metadata.rune] hot = "cdylib"` compiles DLLs that never update the UI because `App::run` does not wire `Runtime::set_hot_view_slot` in `c43facd` and `main.rs`/`lib.rs` forbid `unsafe_code`.
3. **Keep `main.rs` `#[cfg(feature = "hot")]` modules synced with `lib.rs`**: `dx --hot-patch` only patches the binary tip crate (`src/main.rs`). When adding a new top-level `pub mod <name>;` to `apps/desktop/src/lib.rs`, mirror `#[cfg(feature = "hot")] mod <name>;` (private `mod` in the bin root; `dead_code`/`unused_imports` are crate-allowed under `hot`) in `apps/desktop/src/main.rs`, or `dx` will skip live-patching it.
4. **System tray `single_instance` causes silent exit 0**: Dev and packaged builds share `APP_ID = "com.mondchat.jadekaninchen"`. If a Jadekaninchen instance is minimized to the system tray, `rune dev` hands focus to the old window and exits with code 0 silently. Setting `JADEKANINCHEN_HOME` does **not** bypass `single_instance`. Right-click the tray icon -> Quit before running `pnpm run dev*`, or use headless `--scene` for static UI-only checks.
5. **Keep `RUNE_DEV_TARGET_DIR` / `--target-dir` inside `apps/jadekaninchen`**: `launcher_assets::find_dev_daemon_cli` walks up from `current_exe()` to find `apps/daemon/dist/cli.js`. Pointing target dir outside the repo (`C:\temp\...`) makes the shell boot straight into the daemon recovery dialog because both `restart` and `hot` run with `cwd` outside `apps/jadekaninchen`. Default `apps/jadekaninchen/target/` is already gitignored.
6. **TypeScript daemon is neither watched nor hot-reloaded by `rune dev`**: `dev-hot.mjs` only auto-builds `apps/daemon/dist/cli.js` when missing (use `pnpm run dev -- --build-headless` to force). For TS edits (`apps/daemon/`, `packages/*`), run `pnpm run dev:headless` in a second terminal, run `node packages/companion/scripts/copy-personas.mjs` if preset personas changed, then stop and relaunch `pnpm run dev*` (Ctrl+C -> re-run) so the managed Node daemon restarts and loads the new ESM output.
7. **Every `Cargo.toml` / `Cargo.lock` change requires license sync**: CI `guardrails` runs `generate-third-party-notices.mjs --check` against every external crate in `Cargo.lock` (including optional features like `hot` and `[dev-dependencies]`). After any Cargo dependency change, run from `apps/jadekaninchen/`:
   ```powershell
   cargo fetch --manifest-path Cargo.toml --locked
   node apps/desktop/scripts/generate-third-party-notices.mjs --write
   node apps/desktop/scripts/generate-third-party-notices.mjs --check
   ```
   Verify `notCachedRust=0` and audit new crate licenses before committing.

## Red Lines & Rationalizations

| Tempting Shortcut | Reality |
| --- | --- |
| "Let's switch to `rune dev --cdylib` to avoid `dx` on Windows." | Broken on pinned `c43facd`: `App` never mounts `HotViewSlot` and crate forbids `unsafe`. Use `dev:hot` (with `RUNE_DX` if needed) or `dev:restart`. |
| "I'll set `RUNE_DEV_TARGET_DIR=C:\temp\target` to keep the repo clean." | Breaks `find_dev_daemon_cli` ancestor lookup and triggers crash recovery. Keep target dir under `apps/jadekaninchen/target/`. |
| "I'll change `JADEKANINCHEN_HOME` so I don't have to close the tray app." | `single_instance` keys on session + user SID + `APP_ID`, not `JADEKANINCHEN_HOME`. Quit the tray app or use headless `--scene`. |
| "`pnpm run dev:headless` is running, so `control-server.ts` edits apply live." | Node ESM loads at daemon startup. Ctrl+C and relaunch `pnpm run dev*` after `tsc -b` finishes. |
| "It's only a `[dev-dependencies]` or optional `hot` feature crate, so skip `THIRD-PARTY-NOTICES.txt`." | `Cargo.lock` includes optional and dev dependency graphs; CI `guardrails` fails unless `cargo fetch --locked` + `generate-third-party-notices.mjs --write` are run. |
