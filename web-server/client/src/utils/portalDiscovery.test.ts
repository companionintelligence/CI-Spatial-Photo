import { currentHub } from './portalDiscovery';

const config = { issuer: 'https://issuer.example.org', viaServer: true, useCurrentHub: true };
const hub = new URL('https://my.hub.ts.net:15842/view/a_123');

it('keeps a relayed sign-in on the authenticated Hub including its HTTPS port', () => {
  expect(currentHub(config, hub)).toEqual({ url: hub.origin, name: hub.hostname, reach: 'tailnet' });
});

it('keeps discovery for direct, legacy, unauthenticated and non-HTTPS clients', () => {
  expect(currentHub({ ...config, viaServer: false }, hub)).toBeNull();
  expect(currentHub({ ...config, useCurrentHub: undefined }, hub)).toBeNull();
  expect(currentHub({ ...config, useCurrentHub: false }, hub)).toBeNull();
  expect(currentHub(config, new URL('http://hub.test'))).toBeNull();
});
