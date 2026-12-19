# openclaw-agent-acl

[![CI](https://github.com/randuhmm/openclaw-agent-acl/actions/workflows/ci.yml/badge.svg)](https://github.com/randuhmm/openclaw-agent-acl/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@randuhmm/openclaw-agent-acl)](https://www.npmjs.com/package/@randuhmm/openclaw-agent-acl)
[![codecov](https://codecov.io/gh/randuhmm/openclaw-agent-acl/branch/main/graph/badge.svg)](https://codecov.io/gh/randuhmm/openclaw-agent-acl)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

An [OpenClaw](https://openclaw.ai) plugin that restricts MCP server tool access on a per-agent basis using a simple JSON allowlist.

## Why

By default, every agent in OpenClaw can call tools from every connected MCP server. That's fine for a single-agent setup, but breaks down when you run multiple agents with different roles or trust levels — a family cooking assistant shouldn't be able to read your email, a child's agent shouldn't have access to your calendar or smart-home controls, and a work agent probably shouldn't touch personal data.

This plugin lets you lock down specific MCP servers to designated agents without touching OpenClaw's core configuration. You define the rules once in a JSON file; everything else stays open by default.

## How it works

OpenClaw namespaces all MCP tools as `<server>__<tool>` (e.g. `calendar-mcp__list_events`). This plugin intercepts every `before_tool_call` event, extracts the server name from the tool name, and checks whether the calling agent is in that server's allowlist. If not, the call is blocked with a clear reason returned to the agent and logged.

Servers with no rule in `acl.json` are unrestricted — you only list the servers you want to lock down.

## Installation

```bash
openclaw plugins install clawhub:randuhmm/openclaw-agent-acl
```

Or directly from git (for pre-release versions or self-hosted installs):

```bash
openclaw plugins install --force --accept-capabilities git:github.com/randuhmm/openclaw-agent-acl@v1.1.2
```

## Verifying a release

From 1.1.2 on, every release is built once by GitHub Actions from its tag (see `.github/workflows/publish.yml`):

- **npm:** staged with provenance through npm trusted publishing (no long-lived token), then approved by the
  maintainer with 2FA before it goes public (npm staged publishing). After installing,
  `npm audit signatures` checks it; npmjs.com shows the commit and workflow that built it.
- **GitHub release:** the same tarball, with a signed build attestation:
  `gh attestation verify randuhmm-openclaw-agent-acl-1.1.2.tgz --repo randuhmm/openclaw-agent-acl`
- **Tags** from 1.1.3 on are signed with a maintainer SSH key listed in `.github/allowed_signers`:
  `git -c gpg.ssh.allowedSignersFile=.github/allowed_signers verify-tag v1.1.3` (in a clone; prints `Good "git" signature`).
- **Git installs** load the committed `dist/index.js`. CI fails if it differs from what the source builds to, and
  each release's notes list its sha256, so you can pin it: `sha256sum <checkout>/dist/index.js`.

## Configuration

### 1. Create `acl.json`

Copy the example and edit it for your setup:

```bash
cp acl.json.example ~/.openclaw/acl.json
```

```json
{
  "servers": {
    "calendar-mcp": {
      "allowAgents": ["my-assistant"]
    },
    "smart-home": {
      "allowAgents": ["main", "my-assistant"]
    },
    "recipes": {
      "allowAgents": ["family-chef"]
    }
  }
}
```

- `servers` — keys are MCP server names exactly as configured in OpenClaw
- `allowAgents` — agent IDs allowed to call tools from that server
- Servers **not listed** are unrestricted — all agents pass through

### 2. Point the plugin at your `acl.json`

In your `openclaw.json`, configure the `aclPath`:

```json
{
  "plugins": {
    "entries": {
      "agent-acl": {
        "enabled": true,
        "config": {
          "aclPath": "/home/user/.openclaw/acl.json"
        }
      }
    }
  }
}
```

If `aclPath` is omitted, the plugin looks for `acl.json` in its own installed directory.

### 3. Restart the gateway

```bash
openclaw gateway restart
```

## Verification

Confirm the plugin is active:

```bash
openclaw plugins inspect agent-acl --runtime
```

Test it: ask a restricted agent to use a blocked tool — it will receive a refusal, and you'll see a log line like:

```
agent-acl: blocked agent="family-chef" from tool="calendar-mcp__list_events"
```

## Finding your agent IDs

Agent IDs are the identifiers used when creating agents with `openclaw agents create`. List them:

```bash
openclaw agents list
```

The default agent ID is `"main"`.

## Web UI

The plugin includes a browser-based permission editor. Once the gateway is running with the plugin enabled, open:

```
http://localhost:<gateway-port>/agent-acl-ui/
```

The editor requires an authenticated gateway session (same as any other OpenClaw gateway page). It shows:

- **All configured MCP servers** (from `mcp.servers` in your gateway config), including disabled ones
- **All configured agents** (from `agents.list`)
- **Agent IDs present in existing ACL rules** that aren't in config are shown with a "free text" badge

The grid doubles as a **rule builder** — checking an agent's checkbox on a default-open server creates a new rule, unchecking removes it. A per-row "Reset to default-open" button removes the rule entirely. Rule changes saved through the UI take effect immediately without a gateway restart.

### Enabling or moving the UI

The UI is **off by default** (since 1.1.0): anyone holding the gateway token can rewrite the rules through it.
Every change made through it is logged (rules before and after, client address). To turn it on:

```json
{
  "plugins": {
    "entries": {
      "agent-acl": {
        "config": {
          "uiEnabled": true
        }
      }
    }
  }
}
```

Or mount it at a different path:

```json
{
  "plugins": {
    "entries": {
      "agent-acl": {
        "config": {
          "uiPath": "/my-custom-path/"
        }
      }
    }
  }
}
```

## Updating rules

Edit `acl.json` (or use the Web UI) and the gateway will reflect the changes. Changes made through
the UI take effect immediately. Changes made by hand-editing `acl.json` require a gateway restart.

## Troubleshooting

**Plugin is loaded but nothing is being blocked**
Use the server name exactly as it is configured in OpenClaw's `mcp.servers` (case-sensitive). The plugin maps it to
the tool prefix the way OpenClaw does (so `my.server` covers `my-server__*` tools). Startup warns about rules that
name no configured server and about servers that have no rule. To block unlisted servers too, set
`"defaultPolicy": "deny"`.

**Every MCP tool is blocked**
`acl.json` is missing or invalid, and the plugin fails closed. The gateway log line `agent-acl: BLOCKING ALL MCP
TOOLS` names the path and the problem (for example `"allowAgents" ... must be an array of strings`).

**An agent is being blocked unexpectedly**
Run `openclaw agents list` to confirm the exact agent ID. Agent IDs are case-sensitive and must match the string in `allowAgents` exactly.

## Plugin manifest

The plugin uses an ordinary `before_tool_call` hook (a block is terminal and skips lower-priority handlers), so the manifest declares no contracts (`openclaw plugins inspect agent-acl` shows no capabilities). OpenClaw 2026.11 still asks for consent on any git install: add `--force --accept-capabilities` there. Up to 1.0.2 it declared `contracts.trustedToolPolicies`, which only gates `api.registerTrustedToolPolicy()` and was never used.

## Requirements

- OpenClaw `>=2026.6.8` (tested on 2026.6.8 and 2026.11.1)
- Node.js `>=22.19`

## License

MIT
