# base-zem

The zem **base** addon + pane extension. This repo merges what used to live as
six separate addon crates and six separate pane packages in the zem monorepo
into **one server addon** and **one web pane extension**:

| Piece | Id | What it does | Installed by |
| --- | --- | --- | --- |
| `lib/` + `Cargo.toml` — **server addon** | `sh.zem.base` | Terminal PTY, filesystem, git, GitHub, system stats, notes, status items and all their queries/mutations/actions | `zem addon install` → GitHub release |
| `src/` + `package.json` — **web extension** | `sh.zem.base` | The pane UIs for terminal, explorer, empty, stats, version control and notes — one bundle, six pane kinds | host install (desktop shell / dev server) → GitHub release |

The six pane kinds are `terminal`, `explorer`, `general`, `stats`,
`version-control` and `notes`; both the addon manifest and the extension
manifest declare exactly these, and every pane's `entry` points at the same
`./index.js`.

## Layout

```
base/
├── lib/                    Rust addon sources
│   ├── main.rs             addon definition (id, panes, actions, collections, events)
│   ├── general/
│   ├── stats/
│   ├── terminal/
│   ├── version_control/
│   ├── explorer/
│   └── notes/
├── src/                    Vite/React pane sources
│   ├── index.tsx           merged extension entry (registers all six panes)
│   └── panes/<name>/       per-pane UI, one folder per former package
├── Cargo.toml              Rust package manifest (binary: addon)
├── package.json            JS package manifest (pane bundle)
├── extension-manifest.toml      extension install manifest (six [[pane]] entries)
├── shared-runtime.json     host-provided package contract (externals)
├── scripts/                shared-runtime helper + post-build import guard
├── vite.config.ts
├── tsconfig.json
└── .github/workflows/      release pipeline
```

The zem monorepo packages this repo depends on (`zem-addon-sdk`, `@zem-sh/pane`,
`@zem-sh/keybinding`, `@zem-sh/terminal`) are consumed as regular registry
dependencies — nothing is vendored.

## Build

```sh
# server addon (release binary at target/release/addon)
cargo build --release
cargo test

# web pane bundle (dist/index.js + dist/assets/*.ttf)
pnpm install
pnpm build
```

`pnpm build` runs Vite and then `scripts/assert-host-covered.mjs`, which fails
the build if `dist/index.js` imports any bare specifier the host does not
provide (see `shared-runtime.json`). A stray external import would silently 404
against the host import map in production, so it is a hard build error.

Generate the addon manifest from code (the release pipeline does this):

```sh
./target/release/addon --generate-manifest
```

## Release

Push a version tag; CI builds everything and publishes a GitHub Release:

```sh
git tag v1.0.0
git push origin v1.0.0
```

The repo must be **public**: zem's installers download release assets
unauthenticated, so a private repo would 404 on install.

### Release asset contract

zem's installers resolve these asset names — do not rename them:

| Asset | Consumed by |
| --- | --- |
| `base-macos` / `base-linux` | addon installer (`{name}-{os}`, os = Rust `std::env::consts::OS`) |
| `zem-addon-manifest.toml` | addon installer (exact name required) |
| `extension-manifest.toml` | extension installer (exact name required) |
| `index.js` | extension installer (the `pane.entry` from extension-manifest) |
| `terminal.wasm` | extension installer (standalone terminal core → `assets/`) |
| `*.ttf` (flat) | extension installer (terminal fonts → `assets/`) |

**Upload order matters**: the server infers the addon name from the *first*
release asset (text before the last `-`), so the platform binaries must be
uploaded first (`base-macos` → `base`). The release workflow enforces this
order.

### Manifests

Both manifests carry the same metadata so zem can show the repository and
check for updates against its releases:

- `extension-manifest.toml` (web extension): `id`, `name`, `version`,
  `description`, `author`, `repository`, `homepage`, `license` and one
  `[[pane]]` per kind.
- `zem-addon-manifest.toml` (server addon, generated from code with
  `--generate-manifest`): the same metadata plus panes, operations, actions,
  collections, events and config fields. Requires `zem-addon-sdk` >= 0.1.3.

### Side assets

The terminal pane loads nine font files (~16 MB) referenced as
`new URL("assets/<name>.ttf", import.meta.url)` and the terminal core is a
standalone `terminal.wasm`; Vite emits them to `dist/assets/`. GitHub release
asset names cannot contain `/`, so the release uploads them flattened to their
base names and zem's extension installers (desktop shell and dev gateway) map
them back under `assets/` next to `index.js`.

## Install (server addon)

```sh
# latest release
zem addon install <owner>/base

# a specific version (tag must be v{version})
zem addon install <owner>/base@1.0.0
```

Then the server hot-loads the addon — no restart needed (a failed hot-load
falls back to loading it on the next restart).

> The addon id `sh.zem.base` is **not** in zem's `com.zem.` namespace, so
> `AddonManager::is_core_addon` returns false: the addon behaves like any other
> addon — it can be uninstalled through the API and its collections are pruned
> as stale when it is not loaded. Its collections are therefore only synced when
> the addon has a registry row (i.e. it is installed, not merely present on
> disk).

## Install (web extension)

The extension bundle is owned by the **host** that serves the web client — the
zem server knows nothing about it:

- **Desktop shell**: installs and updates `sh.zem.base` into
  `~/.zem/extensions/` at startup (the newest release compatible with the
  app's major version) and on demand from the settings Extensions tab, over
  IPC.
- **Dev server** (`pnpm dev` in the zem repo): the extensions gateway serves
  `~/.zem/extensions` under `/__zem/extensions/` and exposes
  `POST /__zem/extensions/__install` (`{"source": "owner/repo", "tag": "…"}`)
  and `POST /__zem/extensions/__uninstall` (`{"id": "…"}`).
- **Static hosts**: the operator places the bundle under the extensions base
  path themselves.

Installing from the Extensions tab pairs the two halves: the server installs
the addon (`POST /api/addon/install {"source": "owner/repo"}`, which resolves
the release version) and the host installs the matching bundle at that same
version. Uninstall and update work the same way, paired.

## zem integration

The zem monorepo consumes this repo as registry dependencies, nothing vendored:

- the server spawns the addon binary from `~/.zem/addon/` and routes pane
  operations by qualified pane id (`sh.zem.base:<kind>`);
- the host serves the extension bundle from `~/.zem/extensions/sh.zem.base/`
  (desktop: the `zem-ext://` gateway; dev: the Vite plugin) and the web client
  loads it at runtime, registering all six panes into the shared registry.
