import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface AclConfig {
  servers: Record<string, { allowAgents: string[] }>;
}

/**
 * Reads and validates acl.json at startup with the same strict schema as the HTTP write path (since 1.1.0; before,
 * only the top-level "servers" key was checked, so `"allowAgents": "name"` became a substring match). Throws on any
 * problem; the caller then blocks every MCP tool instead of running without rules.
 */
export function loadAcl(aclPath: string): AclConfig {
  let raw: string;
  try {
    raw = readFileSync(aclPath, 'utf8');
  } catch {
    throw new Error(
      `agent-acl: cannot read acl.json at "${aclPath}". ` +
      `Create the file or set aclPath in plugin config.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`agent-acl: acl.json at "${aclPath}" is not valid JSON: ${e}`);
  }
  return validateAclWrite(parsed);
}

/**
 * Strict, schema-locked validation for the HTTP write path. Rejects unknown
 * top-level keys and unknown per-server-rule keys (e.g. "denyAgents",
 * "tools") so this UI can never silently accept or drop fields that belong
 * to a future, unimplemented schema version (v1.2-v1.4).
 */
export function validateAclWrite(value: unknown): AclConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('agent-acl: acl.json must be an object with a top-level "servers" object');
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== 'servers') {
      throw new Error(`agent-acl: unknown top-level key "${key}"; only "servers" is supported`);
    }
  }
  const servers = obj.servers;
  if (servers == null || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new Error('agent-acl: acl.json must have a top-level "servers" object');
  }

  const validatedServers: Record<string, { allowAgents: string[] }> = Object.create(null);
  for (const [serverName, rule] of Object.entries(servers as Record<string, unknown>)) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw new Error(`agent-acl: rule for server "${serverName}" must be an object`);
    }
    const ruleObj = rule as Record<string, unknown>;
    for (const key of Object.keys(ruleObj)) {
      if (key !== 'allowAgents') {
        throw new Error(
          `agent-acl: unknown key "${key}" on server "${serverName}" rule ` +
          `(only "allowAgents" is supported in this schema version)`,
        );
      }
    }
    if (!Array.isArray(ruleObj.allowAgents) || !ruleObj.allowAgents.every((a) => typeof a === 'string')) {
      throw new Error(`agent-acl: "allowAgents" for server "${serverName}" must be an array of strings`);
    }
    validatedServers[serverName] = { allowAgents: [...(ruleObj.allowAgents as string[])] };
  }
  return { servers: validatedServers };
}

/**
 * Writes acl.json atomically: write to a temp file in the same directory,
 * then rename over the target. Readers (including a concurrently-running
 * gateway process) never observe a partially-written file.
 */
export function writeAclAtomic(aclPath: string, config: AclConfig): void {
  const dir = dirname(aclPath);
  const tmpPath = join(
    dir,
    `.acl.json.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const contents = `${JSON.stringify(config, null, 2)}\n`;
  writeFileSync(tmpPath, contents, 'utf8');
  try {
    renameSync(tmpPath, aclPath);
  } catch (e) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // best-effort cleanup; the original error is more useful than this one
    }
    throw e;
  }
}

/**
 * Holds the in-memory ACL so the before_tool_call hook and the HTTP UI's write handler share one view. `acl` is null
 * while acl.json is unusable (the hook then blocks every MCP tool). update() is called after a successful UI write,
 * so the hook reflects edits without a gateway restart.
 */
export class AclStore {
  private acl: AclConfig | null;
  private error: string | undefined;

  constructor(initial: AclConfig | null, error?: string) {
    this.acl = initial;
    this.error = error;
  }

  get(): AclConfig | null {
    return this.acl;
  }

  loadError(): string | undefined {
    return this.error;
  }

  update(next: AclConfig): void {
    this.acl = next;
    this.error = undefined;
  }
}

const SHARED = Symbol.for('openclaw-agent-acl.stores');

/**
 * OpenClaw may call register() more than once (seen on 2026.11), binding the hook from one call and the HTTP route
 * from another. One store per acl.json path, kept on globalThis, makes them all see the same rules.
 */
export function sharedStore(aclPath: string, create: () => AclStore): AclStore {
  const g = globalThis as unknown as Record<symbol, Map<string, AclStore> | undefined>;
  const stores = (g[SHARED] ??= new Map<string, AclStore>());
  let store = stores.get(aclPath);
  if (!store) {
    store = create();
    stores.set(aclPath, store);
  }
  return store;
}

/** Tests only: forget the shared stores. */
export function resetSharedStores(): void {
  delete (globalThis as unknown as Record<symbol, unknown>)[SHARED];
}
