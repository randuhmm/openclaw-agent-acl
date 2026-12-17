import type { AclConfig } from './acl-store.js';

/**
 * OpenClaw names MCP tools `<safe server name>__<tool>`, where the safe name is derived from the configured server
 * name: characters outside [A-Za-z0-9_-] become "-", a name that doesn't start with a letter gets "mcp-" in front,
 * it is cut to 30 characters, and collisions (compared lower-cased, in declaration order) get "-2", "-3", ...
 * acl.json is keyed by the configured name, so the hook must apply the same mapping or such servers would match no
 * rule and stay open. Mirrors assignSafeServerNames in OpenClaw's agent-bundle-mcp-names (2026.11.1).
 */
const SAFE_RE = /[^A-Za-z0-9_-]/g;
const MAX_PREFIX = 30;

function sanitize(raw: string): string {
  const normalized = raw.trim().replace(SAFE_RE, '-') || 'mcp';
  const providerSafe = /^[A-Za-z]/.test(normalized) ? normalized : `mcp-${normalized}`;
  return providerSafe.length > MAX_PREFIX ? providerSafe.slice(0, MAX_PREFIX) : providerSafe;
}

export function assignSafeServerNames(serverNames: string[]): Map<string, string> {
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const name of serverNames) {
    const base = sanitize(name);
    let candidate = base;
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      const suffix = `-${n}`;
      candidate = `${base.slice(0, Math.max(1, MAX_PREFIX - suffix.length))}${suffix}`;
      n += 1;
    }
    used.add(candidate.toLowerCase());
    out.set(name, candidate);
  }
  return out;
}

/** The tool-name prefix a rule key stands for: the configured server's safe name, or the key sanitised alone. */
export function safeNameFor(key: string, assigned: Map<string, string>): string {
  return assigned.get(key) ?? sanitize(key);
}

export type DefaultPolicy = 'allow' | 'deny';

export interface Decision {
  block: boolean;
  blockReason?: string;
  /** the acl.json key that decided, if any */
  server?: string;
}

/** MCP tools are the ones named `<server>__<tool>`; built-in tools (exec, read, ...) are never touched here. */
function isMcpTool(toolName: string): boolean {
  return toolName.includes('__');
}

/**
 * The whole policy. `acl` is null when acl.json could not be loaded: then every MCP tool is blocked (fail closed),
 * never allowed. A tool matches the rule whose safe name is its longest `<name>__` prefix.
 */
export function decide(
  toolName: string,
  agentId: string | undefined,
  acl: AclConfig | null,
  assigned: Map<string, string>,
  defaultPolicy: DefaultPolicy,
  loadError?: string,
): Decision {
  if (acl === null) {
    if (!isMcpTool(toolName)) return { block: false };
    return { block: true, blockReason: `MCP tools are blocked: the tool ACL could not be loaded (${loadError ?? 'unknown error'})` };
  }
  let best: { key: string; prefix: string } | null = null;
  for (const key of Object.keys(acl.servers)) {
    const prefix = safeNameFor(key, assigned);
    if (toolName.startsWith(`${prefix}__`) && (!best || prefix.length > best.prefix.length)) {
      best = { key, prefix };
    }
  }
  if (!best) {
    if (defaultPolicy === 'deny' && isMcpTool(toolName)) {
      return { block: true, blockReason: `No ACL rule covers "${toolName}" and the default policy is deny` };
    }
    return { block: false };
  }
  const agent = agentId ?? 'main';
  if (acl.servers[best.key].allowAgents.includes(agent)) return { block: false, server: best.key };
  return {
    block: true,
    blockReason: `Agent "${agent}" does not have access to "${best.key}" tools`,
    server: best.key,
  };
}
