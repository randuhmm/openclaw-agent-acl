import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { join } from 'node:path';
import { loadAcl, AclStore, sharedStore } from './acl-store.js';
import { registerHttpUi } from './http-ui.js';
import { assignSafeServerNames, decide, safeNameFor, type DefaultPolicy } from './policy.js';

export default definePluginEntry({
  id: 'agent-acl',
  name: 'Agent Tool ACL',
  description: 'Restricts MCP server tool access per agent via acl.json',
  register(api) {
    const warn = (msg: string) => (api.logger.warn ?? api.logger.info)(msg);
    const aclPath: string =
      (api.pluginConfig?.['aclPath'] as string | undefined) ??
      join(api.rootDir!, 'acl.json');
    const defaultPolicy: DefaultPolicy =
      api.pluginConfig?.['defaultPolicy'] === 'deny' ? 'deny' : 'allow';

    // Fail closed: if acl.json is missing or invalid, the hook still registers and blocks every MCP tool. Throwing
    // here would only mark the plugin as errored, and the gateway would start with no rules at all.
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
        `agent-acl: loaded ${Object.keys(acl.servers).length} server rule(s) from ${aclPath} ` +
        `(default policy: ${defaultPolicy})`,
      );
      for (const key of Object.keys(acl.servers)) {
        if (configured.length && !configured.includes(key)) {
          warn(`agent-acl: rule "${key}" names no configured MCP server; it matches tools named "${safeNameFor(key, assigned)}__*"`);
        }
      }
      for (const name of configured) {
        if (!(name in acl.servers) && defaultPolicy === 'allow') {
          warn(`agent-acl: MCP server "${name}" has no rule: every agent may use it`);
        }
      }
    }

    api.on('before_tool_call', async (event, ctx) => {
      const d = decide(event.toolName, ctx.agentId, store.get(), assigned, defaultPolicy, store.loadError());
      if (!d.block) return { block: false };
      api.logger.info(`agent-acl: blocked agent="${ctx.agentId ?? 'main'}" from tool="${event.toolName}"`);
      return { block: true, blockReason: d.blockReason };
    });

    // Off by default since 1.1.0: anyone holding the gateway token could rewrite the rules through it.
    const uiEnabled = (api.pluginConfig?.['uiEnabled'] as boolean | undefined) ?? false;
    if (uiEnabled) {
      const uiPath = (api.pluginConfig?.['uiPath'] as string | undefined) ?? '/agent-acl-ui/';
      registerHttpUi(api, store, aclPath, uiPath);
    }
  },
});
