import assert from 'node:assert/strict';
import test from 'node:test';
import { openApprovalPage } from '../scripts/approval-navigation.mjs';

const issuer = 'https://portal.example.test:15843';
const address = issuer + '/device?user_code=ABCD-EFGH';
const changed = 'page.goto: net::ERR_CERT_VERIFIER_CHANGED at ' + address;

function browser(errors) {
  const visits = [];
  const delays = [];
  return {
    visits, delays,
    async goto(url, options) {
      assert.deepEqual(options, { waitUntil: 'commit' });
      visits.push(url);
      if (errors.length) throw new Error(errors.shift());
      return 'loaded';
    },
    async waitForTimeout(ms) { delays.push(ms); },
  };
}

test('approval browser recovers a cold verifier change without losing the code', async () => {
  const page = browser([changed, changed]);
  assert.equal(await openApprovalPage(page, issuer, address), 'loaded');
  assert.deepEqual(page.visits, Array(3).fill(address));
  assert.deepEqual(page.delays, [500, 1000]);
});

test('persistent verifier changes stop after two retries', async () => {
  const page = browser(Array(3).fill(changed));
  await assert.rejects(openApprovalPage(page, issuer, issuer + '/private'), /VERIFIER_CHANGED/);
  assert.equal(page.visits.length, 3);
});

test('certificate failures and unrelated errors propagate immediately', async () => {
  for (const message of ['net::ERR_CERT_AUTHORITY_INVALID', 'net::ERR_CERT_DATE_INVALID', 'Timeout']) {
    const page = browser([message]);
    await assert.rejects(openApprovalPage(page, issuer, address), { message });
    assert.deepEqual(page.visits, [address]);
  }
});

test('approval navigation never visits another issuer or an API route', async () => {
  const page = browser([]);
  for (const url of [issuer + '/api/auth/device/approve', 'https://other.example/device', 'http://portal.example.test/device']) {
    await assert.rejects(openApprovalPage(page, issuer, url), /Expected a Portal/);
  }
  assert.deepEqual(page.visits, []);
});
