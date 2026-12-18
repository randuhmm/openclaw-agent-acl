# Changelog

## [1.1.2] - 2026-12-18

Same code as 1.1.0 and 1.1.1; this is the first of them on npm.

### Supply chain
- npm releases are **staged** (`npm stage publish`): the trusted publisher may only stage, and a version goes public
  when the maintainer approves it with 2FA. 1.1.1's publish was refused because the workflow still called
  `npm publish`; 1.1.1 is on GitHub and ClawHub only.

## [1.1.1] - 2026-12-18

Meant as the first npm release since 1.0.2 (1.0.3, 1.0.4 and 1.1.0 reached only GitHub and ClawHub; the npm token had
expired), but npm refused it (see 1.1.2). No code changes since 1.1.0.

### Dependencies
- Dev tooling updated (vitest 5, vite 8, TypeScript 7, tsup 9, cross-spawn 7.1.2); the built `dist/` is unchanged.

### Supply chain
- Releases are built once from the tag, attested (`gh attestation verify`), published to npm with provenance via
  trusted publishing (the `NPM_TOKEN` secret is no longer used) and attached to a GitHub release whose notes give
  the sha256 of `dist/index.js` for git installs. Publishing waits for approval in the `release` environment.
- CI fails if the committed `dist/` differs from a fresh build; runs `npm audit signatures`; CodeQL
  (security-extended) and OpenSSF Scorecard workflows; Dependabot for actions and npm.
- Every action is pinned by commit SHA, every workflow starts with least-privilege permissions, and the `clawhub`
  CLI is pinned (0.28.0). `repository.url` normalised (npm provenance checks it against the building repo).

## [1.1.0] - 2026-12-16

Security release. Upgrade from any 1.0.x.

### Security
- **Fails closed when `acl.json` is unusable.** A missing, unreadable or invalid file used to make `register()`
  throw; OpenClaw then marked the plugin as errored and started the gateway with no hook, so every agent could
  use every MCP server. Now the hook is always registered and blocks every MCP tool (`<server>__<tool>`) until
  the file is fixed; built-in tools are not affected. The log says `BLOCKING ALL MCP TOOLS`.
- **Strict validation at load.** `acl.json` is checked with the same schema as the web UI's write path. Before,
  `"allowAgents": "name"` (a string) passed and was matched as a substring.
- **Server names as OpenClaw writes them.** OpenClaw derives each MCP tool prefix from the configured server name
  (unsafe characters become `-`, a leading non-letter gets `mcp-`, 30-character cut, `-2` suffixes for
  collisions). Rules are keyed by the configured name and matched through the same mapping, so a server such as
  `my.server` is no longer silently unrestricted. Tool names are matched by the longest `<name>__` prefix, so
  server names containing `__` work too.
- **Web UI off by default** (`uiEnabled: false`). Anyone with the gateway token could rewrite the rules through it.
  When enabled, every change is logged with what changed and from where.
- One store per `acl.json` shared across repeated `register()` calls, so UI edits reach the active hook.

### Added
- `defaultPolicy: "deny"` plugin option: MCP servers with no rule are blocked for every agent.
- Startup warnings for rules that name no configured server and (with the default `allow`) servers without a rule.
- `files` in package.json: the npm package carries only `dist/`, the manifest, README, LICENSE, CHANGELOG and the
  example.

## [1.0.4] - 2026-12-16

### Fixed
- The gateway did not load 1.0.3 at all on OpenClaw 2026.11: startup only imports plugins whose manifest declares
  `activation.onStartup` (or another activation trigger), and the dropped `trustedToolPolicies` contract had been
  the plugin's only trigger. The manifest now declares `"activation": {"onStartup": true}`, and a test checks it.
  Don't run 1.0.3.

## [1.0.3] - 2026-12-16

### Fixed
- Web UI agent list was empty on OpenClaw 2026.10+: agents moved from the `agents.list` array to
  `agents.entries` keyed by id (doctor migrates it). `knownAgentIds` now reads both.

### Changed
- Dropped `contracts.trustedToolPolicies` from the manifest. It gates `api.registerTrustedToolPolicy()`,
  which the plugin never used; the ordinary `before_tool_call` hook needs no contract. (OpenClaw 2026.11
  still asks for `--accept-capabilities` on any git install, so keep that flag there.)
- Tested against OpenClaw 2026.11.1 (dev dependency pinned for typecheck; CI on Node 24, which it needs);
  peer dependency `>=2026.6.8`.
- CHANGELOG: the web UI notes sat under a second `1.0.1` heading; they shipped in 1.0.2 and are listed there.

## [1.0.2] - 2026-07-01

### Fixed
- Web UI API calls now include `Authorization: Bearer <token>` headers. Previously all
  `fetch()` calls to `api/state` and `api/acl` were unauthenticated, causing 401 errors
  when the UI was accessed via a reverse proxy (nginx, Cloudflare Tunnel, etc.).
  The token is read from the URL hash on first load (`/agent-acl-ui/#<token>`), stripped
  from the URL, and persisted to `sessionStorage` for the remainder of the browser session.

### Added
- **Web UI**: browser-based permission editor served at `/agent-acl-ui/` (configurable via
  `uiPath`). Shows all configured MCP servers and agents in a servers × agents grid; lets
  operators create, edit, and remove ACL rules without hand-editing `acl.json`. Rule changes
  take effect immediately — no gateway restart required for writes made through the UI.
- `uiEnabled` plugin config option (boolean, default `true`) to disable the web UI if not needed.
- `uiPath` plugin config option (string, default `/"/agent-acl-ui/"`) to mount the UI at a
  custom path.
- `acl-store.ts` — extracted `AclConfig` type, `loadAcl()`, strict write-path validator
  (`validateAclWrite`), atomic `writeAclAtomic()` (temp-file + rename, same directory), and
  `AclStore` class shared between the hook and the HTTP handler.
- `http-ui.ts` — `registerHttpUi()` that registers a single prefix-matched HTTP route with
  `auth: "gateway"` / `gatewayRuntimeScopeSurface: "trusted-operator"`, serving static assets
  and two JSON API endpoints (`GET /api/state`, `PUT /api/acl`).
- 45 new unit tests across `acl-store.test.ts` and `http-ui.test.ts` (71 total).

### Changed
- `index.ts` refactored to use `AclStore`; the `before_tool_call` handler reads via
  `store.get()` so the HTTP write handler can share the same mutable reference.
- Build script: `--publicDir ui` copies `ui/agent-acl-ui/` assets to `dist/agent-acl-ui/`.
- `tsconfig.json` extended to cover `acl-store.ts`, `http-ui.ts`, and their test files.

## [1.0.1] — 2026-06-28

### Fixed
- Schema validation now correctly rejects `servers: null` with the expected
  "must have a top-level servers object" error (previously threw a confusing
  "Cannot convert undefined or null to object" from `Object.keys`)

### Added
- Vitest unit test suite (26 tests) with 100% line/branch/function coverage
- `test:coverage` npm script and lcov report via `@vitest/coverage-v8`
- `CLAUDE.md` — developer quick-reference for AI-assisted development
- `SECURITY.md` — vulnerability disclosure policy
- `CONTRIBUTING.md` — setup, test guide, PR checklist, commit style
- CI: coverage reporting + Codecov upload; README badges (CI, npm, codecov, license)

## [1.0.0] — 2026-06-27

### Added
- Initial release: per-agent MCP server allowlist via `before_tool_call` hook
- JSON config (`acl.json`) with server-level rules — servers not listed are unrestricted
- `aclPath` plugin config option for placing `acl.json` outside the plugin directory
- Validated error messages for missing, unreadable, or malformed `acl.json`
- `contracts.trustedToolPolicies` manifest declaration for gateway integration
