import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeIntegrations } from './private-flow.mjs';

function reply(context, path, status) {
  context.emit('response', {
    url: () => 'https://private.example' + path,
    status: () => status,
    ok: () => status >= 200 && status < 300,
  });
}

test('checks only requests made by the current integration scenario', () => {
  const context = new EventEmitter();
  const finish = observeIntegrations(context);
  reply(context, '/api/llm/models', 200);
  reply(context, '/api/llm/models', 304);
  reply(context, '/api/v1/assets', 401);
  reply(context, '/scans/example.glb', 404);
  assert.deepEqual(finish(), { models: 2 });
  assert.equal(context.listenerCount('response'), 0);
});

test('reports every companion failure without leaking private URLs or IDs', () => {
  const context = new EventEmitter();
  const finish = observeIntegrations(context);
  reply(context, '/api/auth/passkey/generate-authenticate-options?code=private', 403);
  reply(context, '/api/llm/models', 500);
  reply(context, '/scans/personal.floor-plan.manifest.json', 404);
  reply(context, '/sessions/personal/colmap-poses.manifest.json', 404);
  reply(context, '/authenticate/whoami', 404);
  assert.throws(finish, {
    message: 'passkey HTTP 403, models HTTP 500, scanManifest HTTP 404, scanManifest HTTP 404, scanAccount HTTP 404',
  });
  assert.equal(context.listenerCount('response'), 0);
});
