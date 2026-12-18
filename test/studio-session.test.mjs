import test from 'node:test';
import assert from 'node:assert/strict';
import { StudioOAuthClient, createEd25519DeviceKey, studioProfile } from '../src/studio-mcp.mjs';

const { origin } = studioProfile('dev');
function device(device_id) {
  return { device_id, device: createEd25519DeviceKey(), access_token: 'stub-access',
    refresh_token: 'stub-refresh', expires_at: Date.now() + 120000 };
}

test('a delayed refresh cannot restore a logout or modify a newer session in the shared profile', async () => {
  for (const status of [200, 401, 403]) {
    for (const replacement of [null, device('second')]) {
      const store = {
        current: device('first'), get() { return this.current; },
        delete() { assert.fail('newer login was removed'); }, set() { assert.fail('stale token was stored'); }
      };
      const client = new StudioOAuthClient('.', { store, fetchImpl: async () => {
        store.current = replacement;
        return Response.json({ access_token: 'stale' }, { status });
      } });
      await assert.rejects(client.refresh(origin), /session changed|expired or revoked/);
      assert.equal(store.current, replacement);
    }
  }
});

test('a late 401 cannot retry as another Studio user and reuses an already renewed token on the same device', async () => {
  for (const changed of [true, false]) {
    const store = { current: device('first'), get() { return this.current; } };
    let calls = 0;
    const client = new StudioOAuthClient('.', { store, fetchImpl: async (url, init) => {
      assert.equal(url, origin + '/mcp/studio/');
      calls++;
      if (calls === 1) {
        store.current = changed ? device('other') : { ...store.current, access_token: 'renewed' };
        return new Response(null, { status: 401 });
      }
      assert.equal(init.headers.Authorization, 'DPoP renewed');
      return Response.json({});
    } });
    const res = client.authorizedFetch(origin, '/mcp/studio/', { method: 'POST' });
    if (changed) await assert.rejects(res, /session changed/);
    else assert.equal((await res).status, 200);
    assert.equal(calls, changed ? 1 : 2);
  }
});
