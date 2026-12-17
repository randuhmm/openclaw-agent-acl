import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  unlinkSync: vi.fn(),
}));

vi.mock('openclaw/plugin-sdk/plugin-entry', () => ({
  definePluginEntry: (config: unknown) => config,
}));

import { readFileSync } from 'node:fs';
import plugin from './index.js';
import { resetSharedStores } from './acl-store.js';

const mockReadFileSync = vi.mocked(readFileSync);

function makeAclJson(servers: Record<string, { allowAgents: string[] }> = {}): string {
  return JSON.stringify({ servers });
}

type BeforeToolCallHandler = (
  event: { toolName: string },
  ctx: { agentId?: string },
) => Promise<{ block: boolean; blockReason?: string }>;

function makeMockApi(opts?: { pluginConfig?: Record<string, unknown>; rootDir?: string }) {
  let capturedHandler: BeforeToolCallHandler | null = null;
  const api = {
    pluginConfig: opts?.pluginConfig,
    rootDir: opts?.rootDir ?? '/fake/root',
    config: { mcp: { servers: {} }, agents: { list: [] } },
    logger: { info: vi.fn(), warn: vi.fn() },
    on: vi.fn((eventName: string, fn: BeforeToolCallHandler) => {
      if (eventName === 'before_tool_call') capturedHandler = fn;
    }),
    registerHttpRoute: vi.fn(),
  };
  const getHandler = (): BeforeToolCallHandler => {
    if (!capturedHandler) throw new Error('before_tool_call handler was not registered');
    return capturedHandler;
  };
  return { api, getHandler };
}

// Cast because definePluginEntry is mocked as a pass-through
const p = plugin as unknown as {
  id: string;
  name: string;
  description: string;
  register: (api: ReturnType<typeof makeMockApi>['api']) => void;
};

beforeEach(() => {
  mockReadFileSync.mockReset();
  resetSharedStores();
});

// ─── Plugin metadata ──────────────────────────────────────────────────────────

describe('plugin metadata', () => {
  it('has the correct id', () => {
    expect(p.id).toBe('agent-acl');
  });

  it('has the correct name', () => {
    expect(p.name).toBe('Agent Tool ACL');
  });

  it('has a description string', () => {
    expect(typeof p.description).toBe('string');
    expect(p.description.length).toBeGreaterThan(0);
  });

  it('exposes a register function', () => {
    expect(typeof p.register).toBe('function');
  });
});

// ─── unusable acl.json: fail closed ─────────────────────────────────────────
// Since 1.1.0 register() never throws on a bad acl.json: a throw only marks the plugin as errored and the gateway
// starts without the hook (every agent could use every MCP server). Instead every MCP tool is blocked.

async function expectFailClosed(api: ReturnType<typeof makeMockApi>['api'], getHandler: () => BeforeToolCallHandler,
                                message: RegExp | string) {
  expect(() => p.register(api)).not.toThrow();
  const handler = getHandler();
  const mcp = await handler({ toolName: 'any-server__tool' }, { agentId: 'agent1' });
  expect(mcp.block).toBe(true);
  expect(mcp.blockReason).toMatch(message);
  expect(await handler({ toolName: 'exec' }, { agentId: 'agent1' })).toEqual({ block: false });
  expect(api.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/BLOCKING ALL MCP TOOLS/));
}

describe('unusable acl.json blocks every MCP tool', () => {
  it('when the file cannot be read (message names the path)', async () => {
    mockReadFileSync.mockImplementation(() => {
      throw new Error('ENOENT: no such file');
    });
    const { api, getHandler } = makeMockApi({ rootDir: '/my/project' });
    await expectFailClosed(api, getHandler, /cannot read acl\.json at "\/my\/project\/acl\.json"/);
  });

  it('when it is not valid JSON', async () => {
    mockReadFileSync.mockReturnValue('not { valid json');
    const { api, getHandler } = makeMockApi();
    await expectFailClosed(api, getHandler, /is not valid JSON/);
  });

  it('when "servers" is missing, an array or null', async () => {
    for (const bad of [{ rules: {} }, { servers: [] }, { servers: null }]) {
      resetSharedStores();
      mockReadFileSync.mockReturnValue(JSON.stringify(bad));
      const { api, getHandler } = makeMockApi();
      await expectFailClosed(api, getHandler, /servers|unknown top-level key/);
    }
  });

  it('when allowAgents is a string (used to be a substring match)', async () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ servers: { ha: { allowAgents: 'jonny-assistant' } } }));
    const { api, getHandler } = makeMockApi();
    await expectFailClosed(api, getHandler, /array of strings/);
  });

  it('when a rule has an unknown key', async () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ servers: { ha: { allowAgents: ['a'], tools: ['x'] } } }));
    const { api, getHandler } = makeMockApi();
    await expectFailClosed(api, getHandler, /unknown key "tools"/);
  });
});

// ─── loadAcl — success ───────────────────────────────────────────────────────

describe('loadAcl — success', () => {
  it('logs the server count and path after a successful load', () => {
    mockReadFileSync.mockReturnValue(makeAclJson({ 'my-mcp': { allowAgents: ['agent1'] } }));
    const { api } = makeMockApi({ rootDir: '/proj' });
    p.register(api);
    expect(api.logger.info).toHaveBeenCalledWith(
      expect.stringContaining('1 server rule(s)'),
    );
    expect(api.logger.info).toHaveBeenCalledWith(expect.stringContaining('/proj/acl.json'));
  });

  it('registers a before_tool_call handler', () => {
    mockReadFileSync.mockReturnValue(makeAclJson());
    const { api } = makeMockApi();
    p.register(api);
    expect(api.on).toHaveBeenCalledWith('before_tool_call', expect.any(Function));
  });
});

// ─── aclPath resolution ───────────────────────────────────────────────────────

describe('aclPath resolution', () => {
  it('uses pluginConfig.aclPath when provided', () => {
    mockReadFileSync.mockReturnValue(makeAclJson());
    const { api } = makeMockApi({ pluginConfig: { aclPath: '/custom/path/acl.json' } });
    p.register(api);
    expect(mockReadFileSync).toHaveBeenCalledWith('/custom/path/acl.json', 'utf8');
  });

  it('defaults to <rootDir>/acl.json when aclPath is absent', () => {
    mockReadFileSync.mockReturnValue(makeAclJson());
    const { api } = makeMockApi({ rootDir: '/workspace' });
    p.register(api);
    expect(mockReadFileSync).toHaveBeenCalledWith('/workspace/acl.json', 'utf8');
  });
});

// ─── before_tool_call handler ────────────────────────────────────────────────

describe('before_tool_call handler', () => {
  function setupWithServers(servers: Record<string, { allowAgents: string[] }>) {
    mockReadFileSync.mockReturnValue(makeAclJson(servers));
    const { api, getHandler } = makeMockApi();
    p.register(api);
    return { handler: getHandler(), api };
  }

  it('returns { block: false } when the server has no ACL rule (default-open)', async () => {
    const { handler } = setupWithServers({});
    const result = await handler({ toolName: 'unknown-server__some_tool' }, { agentId: 'agent1' });
    expect(result).toEqual({ block: false });
  });

  it('returns { block: false } when the agent is in allowAgents', async () => {
    const { handler } = setupWithServers({ 'my-mcp': { allowAgents: ['agent1', 'agent2'] } });
    const result = await handler({ toolName: 'my-mcp__list' }, { agentId: 'agent1' });
    expect(result).toEqual({ block: false });
  });

  it('returns { block: true } when the agent is NOT in allowAgents', async () => {
    const { handler } = setupWithServers({ 'my-mcp': { allowAgents: ['agent1'] } });
    const result = await handler({ toolName: 'my-mcp__list' }, { agentId: 'other-agent' });
    expect(result.block).toBe(true);
  });

  it('blockReason includes the agentId and serverName', async () => {
    const { handler } = setupWithServers({ 'my-mcp': { allowAgents: ['agent1'] } });
    const result = await handler({ toolName: 'my-mcp__list' }, { agentId: 'other-agent' });
    expect(result.blockReason).toContain('other-agent');
    expect(result.blockReason).toContain('my-mcp');
  });

  it('falls back to "main" when ctx.agentId is undefined', async () => {
    const { handler } = setupWithServers({ 'my-mcp': { allowAgents: ['main'] } });
    const result = await handler({ toolName: 'my-mcp__list' }, {});
    expect(result).toEqual({ block: false });
  });

  it('blocks when fallback "main" is not in allowAgents', async () => {
    const { handler } = setupWithServers({ 'my-mcp': { allowAgents: ['agent1'] } });
    const result = await handler({ toolName: 'my-mcp__list' }, {});
    expect(result.block).toBe(true);
  });

  it('allows when fallback "main" is in allowAgents', async () => {
    const { handler } = setupWithServers({ 'my-mcp': { allowAgents: ['main', 'agent1'] } });
    const result = await handler({ toolName: 'my-mcp__list' }, {});
    expect(result).toEqual({ block: false });
  });

  it('extracts server name correctly from a double-underscore tool name', async () => {
    const { handler } = setupWithServers({ 'calendar-mcp': { allowAgents: ['agent1'] } });
    const result = await handler({ toolName: 'calendar-mcp__list_events' }, { agentId: 'agent1' });
    expect(result).toEqual({ block: false });
  });

  it('extracts only the first segment when the tool name has multiple __', async () => {
    const { handler } = setupWithServers({ 'calendar-mcp': { allowAgents: ['agent1'] } });
    const result = await handler(
      { toolName: 'calendar-mcp__category__list_events' },
      { agentId: 'agent1' },
    );
    expect(result).toEqual({ block: false });
  });

  it('calls api.logger.info when blocking a call', async () => {
    const { handler, api } = setupWithServers({ 'my-mcp': { allowAgents: ['agent1'] } });
    await handler({ toolName: 'my-mcp__list' }, { agentId: 'blocked-agent' });
    const logCalls = (api.logger.info as ReturnType<typeof vi.fn>).mock.calls;
    const blockLog = logCalls.find((args: unknown[]) =>
      typeof args[0] === 'string' && args[0].includes('blocked'),
    );
    expect(blockLog).toBeDefined();
  });

  it('does NOT call logger for an allowed call', async () => {
    const { handler, api } = setupWithServers({ 'my-mcp': { allowAgents: ['agent1'] } });
    // Reset logger to ignore the initial load log
    (api.logger.info as ReturnType<typeof vi.fn>).mockClear();
    await handler({ toolName: 'my-mcp__list' }, { agentId: 'agent1' });
    expect(api.logger.info).not.toHaveBeenCalled();
  });
});
