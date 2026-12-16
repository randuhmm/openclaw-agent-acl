import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync(new URL('./openclaw.plugin.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

describe('openclaw.plugin.json', () => {
  it('loads at gateway startup (a hook-only plugin has no other activation trigger)', () => {
    // OpenClaw 2026.11 imports plugins at startup only when the manifest says so; without this the
    // before_tool_call hook never registers and no ACL is enforced (1.0.3).
    expect(manifest.activation?.onStartup).toBe(true);
  });

  it('keeps the id the gateway config uses', () => {
    expect(manifest.id).toBe('agent-acl');
    expect(pkg.openclaw.extensions).toEqual(['./dist/index.js']);
  });
});
