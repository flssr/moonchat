---
name: releasing-mondchat
description: Use when cutting a MondChat or Jadekaninchen desktop release, rolling back a desktop release pointer or backend deployment, troubleshooting CI/CD/canary/release workflows, or modifying installers and update manifests in MoonChat.
---

# Releasing MondChat & Jadekaninchen

## Overview

MondChat's public repository runs 4 decoupled GitHub Actions workflows with independent tracks: `ci.yml` is a read-only gate; `publish-images.yml` builds and pushes backend images to GHCR with Artifact Attestations and dispatches to the private Ops repository when needed (including `deploy-site` when `site/` changes); desktop apps publish **canary** builds automatically on relevant `main` changes and **immutable stable** releases only on version tags. Real production orchestration, SSH credentials, backend deployment/rollback, and `mondchat.com` site deployment live in the private Ops repository.

Full architecture details live in [deployment.md](../../docs/truth/deployment.md) and [site.md](../../docs/truth/frontend/site.md).

## Channel & Workflow Map

| Target | Workflow | Trigger | Version / Tag | Release / Channel | Manifest Contract |
| --- | --- | --- | --- | --- | --- |
| **CI Gate** | [ci.yml](../../.github/workflows/ci.yml) | PR, `main`, manual | — | Read-only gate (never publishes) | — |
| **Images & Ops Dispatch** | `publish-images.yml` | `main` / manual | 40-char Git SHA | GHCR `:latest` + `:<sha>` (keeps last 10 SHAs) + Artifact Attestation | `repository_dispatch` to private Ops repo |
| **Site** | `publish-images.yml` on `site/` changes → private Ops repo `deploy-site` | `site/` changed on `main` | Content hash `?v=` | `mondchat.com` static root (private Ops repo) | Fixed pointer links only |
| **MondChat Canary** | [release-mondchat.yml](../../.github/workflows/release-mondchat.yml) | CI on `main` (if `desktop/` or `ws.proto` changed) / manual | `<X.Y.Z>-canary.<run>` | `mondchat-canary` (prerelease) | Schema v1 + `build = run_number` |
| **MondChat Stable** | [release-mondchat.yml](../../.github/workflows/release-mondchat.yml) | Tag `mondchat-v<X.Y.Z>` | `X.Y.Z` | Immutable `mondchat-v<X.Y.Z>` (`Latest`) + pointer `preview` | Schema v1 + `build = M*1e6 + m*1e3 + p` |
| **Jadekaninchen Canary** | [release-jadekaninchen.yml](../../.github/workflows/release-jadekaninchen.yml) | CI on `main` (if `apps/jadekaninchen/` or `ws.proto` changed) / manual | `<X.Y.Z>-canary.<run>` | `jadekaninchen-canary` (prerelease) | Schema v1, semver-only (no `build`) |
| **Jadekaninchen Stable** | [release-jadekaninchen.yml](../../.github/workflows/release-jadekaninchen.yml) | Tag `jadekaninchen-v<X.Y.Z>` | `X.Y.Z` | Immutable `jadekaninchen-v<X.Y.Z>` (`--latest=false`) + pointer `jadekaninchen-latest` | Schema v1, semver-only (no `build`) |

Both desktop workflows produce portable `.zip`, Inno Setup `.exe`, `.sha256` sidecars, and `latest.json` on GitHub Releases only (no external CDN/mirrors).

## Standard Operations

### 1. Cut a Desktop Stable Release

Always start from a clean, up-to-date `main` branch. Never hand-edit version files one by one.

```powershell
# MondChat (updates desktop/pubspec.yaml, commits, creates annotated tag mondchat-v<X.Y.Z>)
node .github/scripts/release.mjs mondchat 1.3.0

# Jadekaninchen (syncs 6 package.json + Cargo.toml + Cargo.lock, commits, creates jadekaninchen-v<X.Y.Z>)
node .github/scripts/release.mjs jadekaninchen 0.2.0

# Review commit & tag, then push to trigger release workflow
git push origin main --follow-tags
```

Pre-push checklist:
- If Jadekaninchen dependencies changed, run `cargo fetch --manifest-path apps/jadekaninchen/Cargo.toml --locked` and `node apps/jadekaninchen/apps/desktop/scripts/generate-third-party-notices.mjs --check` first.
- For Jadekaninchen releases, complete the Windows manual smoke items in [jadekaninchen.md](../../docs/truth/frontend/jadekaninchen.md) (tray localization, single-instance handoff, update check, crash log open).

### 2. Emergency Desktop Rollback (< 1 minute, no rebuild)

Use `promote` to point the stable pointer release (`preview` or `jadekaninchen-latest`) back to a previous immutable archive tag:

```powershell
# MondChat pointer rollback (updates preview/latest.json, MondChat-win.zip, MondChat-Setup.exe)
gh workflow run release-mondchat.yml -f channel=promote -f promote_tag=mondchat-v1.2.6

# Jadekaninchen pointer rollback (updates jadekaninchen-latest/*)
gh workflow run release-jadekaninchen.yml -f channel=promote -f promote_tag=jadekaninchen-v0.1.0
```

**Critical rollback boundaries:**
1. **GitHub `Latest` badge (MondChat only)**: `promote` updates `preview`, not the broken archive's `Latest` badge (which `site/index.html` no-JS fallback links to). Mark the **known-good** archive as `Latest` so GitHub demotes the broken tag; never pass the broken tag to `--latest`:
   ```powershell
   # <good-tag> is the known-good archive you promoted to, e.g. mondchat-v1.2.6
   gh release edit <good-tag> --latest
   ```
2. **Already-upgraded clients do not auto-downgrade**: MondChat compares `latest.build > current.build` and Jadekaninchen compares `latest > current` semver. `promote` immediately stops new downloads and un-upgraded users; to automatically fix already-upgraded users, cut a forward hotfix patch tag (e.g. `mondchat-v1.3.1`), or tell affected users to reinstall from `mondchat.com` / run `updater\update-mondchat.ps1 -Force`.

### 3. Emergency Backend Rollback (private Ops repository)

Production compose, SSH credentials, and deployment/rollback automation live in the private Ops repository; the public repo never deploys to production. `publish-images.yml` publishes `:latest` and commit SHA tags to GHCR (retaining `latest` plus the last 10 SHAs) with Artifact Attestations.

To roll back, verify the target 40-char SHA tag exists in GHCR, then run the private Ops repository's **`Deploy Backend`** workflow (`.github/workflows/deploy-backend.yml`) with that 40-char lowercase SHA in its `target_sha` input:

```powershell
gh workflow run deploy-backend.yml --repo <owner>/<private-ops-repo> --ref main -f target_sha=<40-char-lowercase-sha>
```

A green public `Publish Images` run only means the GHCR build/push and the `repository_dispatch` event succeeded; it does not wait for production rollout. Confirm the live deployment in the private repository's Actions run for `Deploy Backend` (health checks and `.deployed-sha` persistence).

### 3.1 Emergency Site Rollback (private Ops repository)

`site/` changes merged to `main` and passing CI are deployed automatically by the private Ops repository's **`Deploy Site`** workflow (`.github/workflows/deploy-site.yml`), triggered by `publish-images.yml`'s `deploy-site` dispatch. To roll back the live site, run `Deploy Site` in the private Ops repository with the known-good 40-char public commit SHA in its `target_sha` input:

```powershell
gh workflow run deploy-site.yml --repo <owner>/<private-ops-repo> --ref main -f target_sha=<40-char-lowercase-sha>
```

Again, a green public `Publish Images` run only confirms the dispatch event was sent; confirm the actual sync and SHA-256 smoke checks in the private repository's Actions run for `Deploy Site`.

### 4. Manual Canary / Verification

```powershell
gh workflow run release-mondchat.yml -f channel=canary
gh workflow run release-jadekaninchen.yml -f channel=canary
node --test .github/scripts/guardrails.test.mjs
```

## Red Lines & Common Traps

| Trap / Rationalization | Reality & Required Action |
| --- | --- |
| "I'll just edit `package.json` / `pubspec.yaml` manually and tag." | Misses `Cargo.lock` or `pubspec.yaml` build code and fails CI lockstep/tag checks. Always use `.github/scripts/release.mjs`. |
| "I'll use `GITHUB_RUN_NUMBER` for MondChat stable `build`." | New workflows reset run numbers to `1`, breaking upgrades for legacy clients with higher `build.txt`. Stable builds **must** use `computeStableBuildNumber` (`M*1e6 + m*1e3 + p`). |
| "Add `build` to Jadekaninchen `latest.json` so both look identical." | Violates Jadekaninchen's semver-only contract and fails `guardrails.test.mjs`. Keep `build` absent from Jadekaninchen manifests. |
| "Let Jadekaninchen mark `--latest` on GitHub Releases." | Steals the repository `Latest` badge from MondChat. Jadekaninchen stable tags must use `--latest=false` and pointers stay `--prerelease`. |
| "Just `promote` back to `1.2.6`; everyone is fixed." | Stops new installs only; update GitHub `Latest` badge and cut `1.3.1` to move already-upgraded clients forward. |
| "A `desktop/` PR merged to `main` didn't update `mondchat.com` or my installed app—is CI broken?" | Expected behavior. `main` only updates `*-canary` on `desktop/`/`apps/jadekaninchen/` path changes. `site/` changes merged to `main` and passing CI are automatically dispatched by `publish-images.yml` to the private Ops repo and deployed to `mondchat.com`; desktop stable builds and the fixed download pointers (`preview` / `jadekaninchen-latest`, which `mondchat.com` links to) update only on version tags or `promote`. |
| "Add desktop publishing back into `ci.yml` to save a workflow file." | Never couple publishing to `ci.yml`—Windows runner flakes would block backend CD and site deploys, and unverified commits could publish. |
