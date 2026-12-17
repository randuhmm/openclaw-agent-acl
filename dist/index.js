// index.ts
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { join as join3 } from "path";

// acl-store.ts
import { readFileSync, writeFileSync, renameSync, unlinkSync } from "fs";
import { dirname, join } from "path";
function loadAcl(aclPath) {
  let raw;
  try {
    raw = readFileSync(aclPath, "utf8");
  } catch {
    throw new Error(
      `agent-acl: cannot read acl.json at "${aclPath}". Create the file or set aclPath in plugin config.`
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`agent-acl: acl.json at "${aclPath}" is not valid JSON: ${e}`);
  }
  return validateAclWrite(parsed);
}
function validateAclWrite(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error('agent-acl: acl.json must be an object with a top-level "servers" object');
  }
  const obj = value;
  for (const key of Object.keys(obj)) {
    if (key !== "servers") {
      throw new Error(`agent-acl: unknown top-level key "${key}"; only "servers" is supported`);
    }
  }
  const servers = obj.servers;
  if (servers == null || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error('agent-acl: acl.json must have a top-level "servers" object');
  }
  const validatedServers = /* @__PURE__ */ Object.create(null);
  for (const [serverName, rule] of Object.entries(servers)) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw new Error(`agent-acl: rule for server "${serverName}" must be an object`);
    }
    const ruleObj = rule;
    for (const key of Object.keys(ruleObj)) {
      if (key !== "allowAgents") {
        throw new Error(
          `agent-acl: unknown key "${key}" on server "${serverName}" rule (only "allowAgents" is supported in this schema version)`
        );
      }
    }
    if (!Array.isArray(ruleObj.allowAgents) || !ruleObj.allowAgents.every((a) => typeof a === "string")) {
      throw new Error(`agent-acl: "allowAgents" for server "${serverName}" must be an array of strings`);
    }
    validatedServers[serverName] = { allowAgents: [...ruleObj.allowAgents] };
  }
  return { servers: validatedServers };
}
function writeAclAtomic(aclPath, config) {
  const dir = dirname(aclPath);
  const tmpPath = join(
    dir,
    `.acl.json.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const contents = `${JSON.stringify(config, null, 2)}
`;
  writeFileSync(tmpPath, contents, "utf8");
  try {
    renameSync(tmpPath, aclPath);
  } catch (e) {
    try {
      unlinkSync(tmpPath);
    } catch {
    }
    throw e;
  }
}
var AclStore = class {
  acl;
  error;
  constructor(initial, error) {
    this.acl = initial;
    this.error = error;
  }
  get() {
    return this.acl;
  }
  loadError() {
    return this.error;
  }
  update(next) {
    this.acl = next;
    this.error = void 0;
  }
};
var SHARED = /* @__PURE__ */ Symbol.for("openclaw-agent-acl.stores");
function sharedStore(aclPath, create) {
  const g = globalThis;
  const stores = g[SHARED] ??= /* @__PURE__ */ new Map();
  let store = stores.get(aclPath);
  if (!store) {
    store = create();
    stores.set(aclPath, store);
  }
  return store;
}

// http-ui.ts
import { readFileSync as readFileSync2 } from "fs";
import { dirname as dirname2, extname, join as join2, normalize, sep } from "path";
import { fileURLToPath } from "url";
var MAX_BODY_BYTES = 1024 * 1024;
var CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};
function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}
async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let totalBytes = 0;
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.byteLength;
      if (totalBytes > maxBytes) {
        return { ok: false, status: 413, message: "payload too large" };
      }
      chunks.push(buffer);
    }
  } catch {
    return { ok: false, status: 400, message: "failed to read request body" };
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) {
    return { ok: false, status: 400, message: "request body must be JSON" };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, message: "request body must be valid JSON" };
  }
}
function resolveStaticPath(staticDir, uiPath, requestPath) {
  let rel = requestPath.slice(uiPath.length);
  if (rel === "" || rel === "/") rel = "index.html";
  if (rel.startsWith("/")) rel = rel.slice(1);
  const resolved = normalize(join2(staticDir, rel));
  if (resolved !== staticDir && !resolved.startsWith(staticDir + sep)) {
    return null;
  }
  return resolved;
}
function serveStatic(res, filePath) {
  let contents;
  try {
    contents = readFileSync2(filePath);
  } catch {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain");
    res.end("Not found");
    return;
  }
  const ext = extname(filePath);
  res.statusCode = 200;
  res.setHeader("Content-Type", CONTENT_TYPES[ext] ?? "application/octet-stream");
  res.setHeader("Cache-Control", "no-store");
  res.end(contents);
}
function knownAgents(agents) {
  const a = agents ?? {};
  const ids = /* @__PURE__ */ new Set();
  if (a.entries && typeof a.entries === "object") Object.keys(a.entries).forEach((id) => ids.add(id));
  if (Array.isArray(a.list)) a.list.forEach((x) => typeof x?.id === "string" && ids.add(x.id));
  return [...ids];
}
function buildViewModel(api, store, aclPath) {
  const mcpServers = api.config.mcp?.servers ?? {};
  const knownMcpServers = Object.entries(mcpServers).map(([name, cfg]) => ({
    name,
    enabled: cfg?.enabled !== false
  }));
  const knownAgentIds = knownAgents(api.config.agents);
  return {
    servers: store.get()?.servers ?? {},
    loadError: store.loadError() ?? null,
    knownMcpServers,
    knownAgentIds,
    aclPath
  };
}
async function handlePutAcl(req, res, store, aclPath, log) {
  const body = await readJsonBody(req, MAX_BODY_BYTES);
  if (!body.ok) {
    sendJson(res, body.status, { error: body.message });
    return;
  }
  let config;
  try {
    config = validateAclWrite(body.value);
  } catch (e) {
    sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) });
    return;
  }
  try {
    writeAclAtomic(aclPath, config);
  } catch (e) {
    sendJson(res, 500, {
      error: `failed to write acl.json: ${e instanceof Error ? e.message : String(e)}`
    });
    return;
  }
  const before = store.get()?.servers ?? {};
  store.update(config);
  const keys = /* @__PURE__ */ new Set([...Object.keys(before), ...Object.keys(config.servers)]);
  const changes = [...keys].filter((k) => JSON.stringify(before[k]?.allowAgents ?? null) !== JSON.stringify(config.servers[k]?.allowAgents ?? null)).map((k) => `${k}: ${JSON.stringify(before[k]?.allowAgents ?? null)} -> ${JSON.stringify(config.servers[k]?.allowAgents ?? null)}`);
  log(`agent-acl: ACL replaced through the web UI from ${req.socket?.remoteAddress ?? "unknown"}; ${Object.keys(config.servers).length} rule(s); changes: ${changes.length ? changes.join("; ") : "none"}`);
  sendJson(res, 200, { servers: config.servers });
}
function registerHttpUi(api, store, aclPath, uiPath = "/agent-acl-ui/") {
  const normalizedPath = uiPath.endsWith("/") ? uiPath : `${uiPath}/`;
  const staticDir = join2(dirname2(fileURLToPath(import.meta.url)), "agent-acl-ui");
  const statePath = `${normalizedPath}api/state`;
  const aclApiPath = `${normalizedPath}api/acl`;
  api.registerHttpRoute({
    path: normalizedPath,
    match: "prefix",
    auth: "gateway",
    gatewayRuntimeScopeSurface: "trusted-operator",
    handler: async (req, res) => {
      const url = req.url ?? "";
      const pathname = url.split("?")[0];
      const method = (req.method ?? "GET").toUpperCase();
      if (pathname === statePath && method === "GET") {
        sendJson(res, 200, buildViewModel(api, store, aclPath));
        return true;
      }
      if (pathname === aclApiPath) {
        if (method === "PUT") {
          await handlePutAcl(req, res, store, aclPath, (m) => (api.logger.warn ?? api.logger.info)(m));
        } else {
          res.setHeader("Allow", "PUT");
          sendJson(res, 405, { error: "Method Not Allowed" });
        }
        return true;
      }
      if (pathname.startsWith(normalizedPath) && method === "GET") {
        const assetPath = resolveStaticPath(staticDir, normalizedPath, pathname);
        if (!assetPath) {
          sendJson(res, 400, { error: "invalid path" });
          return true;
        }
        serveStatic(res, assetPath);
        return true;
      }
      return false;
    }
  });
}

// policy.ts
var SAFE_RE = /[^A-Za-z0-9_-]/g;
var MAX_PREFIX = 30;
function sanitize(raw) {
  const normalized = raw.trim().replace(SAFE_RE, "-") || "mcp";
  const providerSafe = /^[A-Za-z]/.test(normalized) ? normalized : `mcp-${normalized}`;
  return providerSafe.length > MAX_PREFIX ? providerSafe.slice(0, MAX_PREFIX) : providerSafe;
}
function assignSafeServerNames(serverNames) {
  const used = /* @__PURE__ */ new Set();
  const out = /* @__PURE__ */ new Map();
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
function safeNameFor(key, assigned) {
  return assigned.get(key) ?? sanitize(key);
}
function isMcpTool(toolName) {
  return toolName.includes("__");
}
function decide(toolName, agentId, acl, assigned, defaultPolicy, loadError) {
  if (acl === null) {
    if (!isMcpTool(toolName)) return { block: false };
    return { block: true, blockReason: `MCP tools are blocked: the tool ACL could not be loaded (${loadError ?? "unknown error"})` };
  }
  let best = null;
  for (const key of Object.keys(acl.servers)) {
    const prefix = safeNameFor(key, assigned);
    if (toolName.startsWith(`${prefix}__`) && (!best || prefix.length > best.prefix.length)) {
      best = { key, prefix };
    }
  }
  if (!best) {
    if (defaultPolicy === "deny" && isMcpTool(toolName)) {
      return { block: true, blockReason: `No ACL rule covers "${toolName}" and the default policy is deny` };
    }
    return { block: false };
  }
  const agent = agentId ?? "main";
  if (acl.servers[best.key].allowAgents.includes(agent)) return { block: false, server: best.key };
  return {
    block: true,
    blockReason: `Agent "${agent}" does not have access to "${best.key}" tools`,
    server: best.key
  };
}

// index.ts
var index_default = definePluginEntry({
  id: "agent-acl",
  name: "Agent Tool ACL",
  description: "Restricts MCP server tool access per agent via acl.json",
  register(api) {
    const warn = (msg) => (api.logger.warn ?? api.logger.info)(msg);
    const aclPath = api.pluginConfig?.["aclPath"] ?? join3(api.rootDir, "acl.json");
    const defaultPolicy = api.pluginConfig?.["defaultPolicy"] === "deny" ? "deny" : "allow";
    const store = sharedStore(aclPath, () => {
      try {
        return new AclStore(loadAcl(aclPath));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        warn(`agent-acl: BLOCKING ALL MCP TOOLS until acl.json is fixed: ${msg}`);
        return new AclStore(null, msg);
      }
    });
    const configured = Object.keys(api.config?.mcp?.servers ?? {});
    const assigned = assignSafeServerNames(configured);
    const acl = store.get();
    if (acl) {
      api.logger.info(
        `agent-acl: loaded ${Object.keys(acl.servers).length} server rule(s) from ${aclPath} (default policy: ${defaultPolicy})`
      );
      for (const key of Object.keys(acl.servers)) {
        if (configured.length && !configured.includes(key)) {
          warn(`agent-acl: rule "${key}" names no configured MCP server; it matches tools named "${safeNameFor(key, assigned)}__*"`);
        }
      }
      for (const name of configured) {
        if (!(name in acl.servers) && defaultPolicy === "allow") {
          warn(`agent-acl: MCP server "${name}" has no rule: every agent may use it`);
        }
      }
    }
    api.on("before_tool_call", async (event, ctx) => {
      const d = decide(event.toolName, ctx.agentId, store.get(), assigned, defaultPolicy, store.loadError());
      if (!d.block) return { block: false };
      api.logger.info(`agent-acl: blocked agent="${ctx.agentId ?? "main"}" from tool="${event.toolName}"`);
      return { block: true, blockReason: d.blockReason };
    });
    const uiEnabled = api.pluginConfig?.["uiEnabled"] ?? false;
    if (uiEnabled) {
      const uiPath = api.pluginConfig?.["uiPath"] ?? "/agent-acl-ui/";
      registerHttpUi(api, store, aclPath, uiPath);
    }
  }
});
export {
  index_default as default
};
