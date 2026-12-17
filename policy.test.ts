import { describe, it, expect, vi, beforeEach } from 'vitest';
import { assignSafeServerNames, decide, safeNameFor } from './policy.js';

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

const acl = (servers: Record<string, string[]>) => ({
  servers: Object.fromEntries(Object.entries(servers).map(([k, v]) => [k, { allowAgents: v }])),
});

describe('assignSafeServerNames (mirrors OpenClaw)', () => {
  it('keeps simple names', () => {
    expect(assignSafeServerNames(['ha', 'family-mealie'])).toEqual(new Map([['ha', 'ha'], ['family-mealie', 'family-mealie']]));
  });

  it('replaces unsafe characters, prefixes non-letters, cuts to 30', () => {
    const m = assignSafeServerNames(['my.server', '1password', 'x'.repeat(40)]);
    expect(m.get('my.server')).toBe('my-server');
    expect(m.get('1password')).toBe('mcp-1password');
    expect(m.get('x'.repeat(40))).toBe('x'.repeat(30));
  });

  it('suffixes collisions in declaration order, case-insensitively', () => {
    const m = assignSafeServerNames(['a.b', 'a-b', 'A_B', 'a_b']);
    expect([...m.values()]).toEqual(['a-b', 'a-b-2', 'A_B', 'a_b-2']);
  });

  it('safeNameFor falls back to sanitising a key that is not configured', () => {
    expect(safeNameFor('my.server', new Map())).toBe('my-server');
  });
});

describe('decide', () => {
  const none = new Map<string, string>();

  it('matches a rule written with the configured (unsafe) server name', () => {
    const assigned = assignSafeServerNames(['my.server']);
    const a = acl({ 'my.server': ['ok'] });
    expect(decide('my-server__list', 'ok', a, assigned, 'allow').block).toBe(false);
    expect(decide('my-server__list', 'other', a, assigned, 'allow').block).toBe(true);
  });

  it('a collision-suffixed server is governed by its own rule', () => {
    const assigned = assignSafeServerNames(['a.b', 'a-b']);
    const a = acl({ 'a.b': ['one'], 'a-b': ['two'] });
    expect(decide('a-b__t', 'one', a, assigned, 'allow').block).toBe(false);
    expect(decide('a-b-2__t', 'one', a, assigned, 'allow').block).toBe(true);
    expect(decide('a-b-2__t', 'two', a, assigned, 'allow').block).toBe(false);
  });

  it('server names containing "__" match by longest prefix', () => {
    const a = acl({ a: ['x'], a__b: ['y'] });
    expect(decide('a__b__tool', 'y', a, none, 'allow').block).toBe(false);
    expect(decide('a__b__tool', 'x', a, none, 'allow').block).toBe(true);
    expect(decide('a__tool', 'x', a, none, 'allow').block).toBe(false);
  });

  it('a prefix of a server name does not match another server', () => {
    const a = acl({ home: ['x'] });
    expect(decide('homebox__list', 'y', a, none, 'allow').block).toBe(false);   // no rule for homebox: default allow
    expect(decide('homebox__list', 'y', a, none, 'deny').block).toBe(true);
  });

  it('default deny blocks unlisted MCP tools but not built-in tools', () => {
    const a = acl({});
    expect(decide('srv__t', 'x', a, none, 'deny')).toMatchObject({ block: true });
    expect(decide('exec', 'x', a, none, 'deny')).toEqual({ block: false });
  });

  it('a null ACL blocks every MCP tool and nothing else', () => {
    expect(decide('srv__t', 'x', null, none, 'allow', 'boom')).toMatchObject({ block: true, blockReason: expect.stringContaining('boom') });
    expect(decide('read', 'x', null, none, 'allow')).toEqual({ block: false });
  });

  it('an agent id is matched exactly, never as a substring', () => {
    const a = acl({ ha: ['jonny-assistant'] });
    expect(decide('ha__call', 'jonny', a, none, 'allow').block).toBe(true);
    expect(decide('ha__call', 'assistant', a, none, 'allow').block).toBe(true);
    expect(decide('ha__call', 'Jonny-Assistant', a, none, 'allow').block).toBe(true);
  });

  it('a missing agent id is "main"', () => {
    expect(decide('ha__call', undefined, acl({ ha: ['main'] }), none, 'allow').block).toBe(false);
  });
});

describe('register() wiring', () => {
  type Handler = (e: { toolName: string }, c: { agentId?: string }) => Promise<{ block: boolean }>;

  function api(pluginConfig: Record<string, unknown>, servers: Record<string, unknown> = {}) {
    let handler: Handler | null = null;
    const a = {
      pluginConfig,
      rootDir: '/root',
      config: { mcp: { servers }, agents: { list: [] } },
      logger: { info: vi.fn(), warn: vi.fn() },
      on: vi.fn((name: string, fn: Handler) => { if (name === 'before_tool_call') handler = fn; }),
      registerHttpRoute: vi.fn(),
    };
    return { a, handler: () => handler! };
  }

  beforeEach(() => {
    resetSharedStores();
    vi.mocked(readFileSync).mockReset();
  });

  it('uses the configured server names for matching', async () => {
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify(acl({ 'my.server': ['ok'] })));
    const { a, handler } = api({}, { 'my.server': {} });
    (plugin as unknown as { register: (x: unknown) => void }).register(a);
    expect((await handler()({ toolName: 'my-server__x' }, { agentId: 'other' })).block).toBe(true);
  });

  it('warns about servers without a rule under default allow, and honours defaultPolicy deny', async () => {
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify(acl({})));
    const allow = api({}, { open: {} });
    (plugin as unknown as { register: (x: unknown) => void }).register(allow.a);
    expect(allow.a.logger.warn).toHaveBeenCalledWith(expect.stringContaining('"open" has no rule'));
    resetSharedStores();
    const deny = api({ defaultPolicy: 'deny' }, { open: {} });
    (plugin as unknown as { register: (x: unknown) => void }).register(deny.a);
    expect((await deny.handler()({ toolName: 'open__x' }, { agentId: 'a' })).block).toBe(true);
  });

  it('several register() calls share one store, and the UI is off by default', () => {
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify(acl({})));
    const first = api({});
    const second = api({});
    (plugin as unknown as { register: (x: unknown) => void }).register(first.a);
    (plugin as unknown as { register: (x: unknown) => void }).register(second.a);
    expect(vi.mocked(readFileSync)).toHaveBeenCalledTimes(1);
    expect(first.a.registerHttpRoute).not.toHaveBeenCalled();
  });
});
