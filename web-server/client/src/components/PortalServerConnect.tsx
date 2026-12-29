import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2, LogIn, Server } from 'lucide-react';
import { probeServer, setApiTarget } from '../utils/apiTarget';
import { nativeShell } from '../utils/nativeShell';
import {
  findPortalBackends,
  PortalBackend,
  PortalBackends,
  PortalEndpoint,
  PortalGrant,
  PortalSignIn,
  startPortalSignIn,
  waitForPortalApproval,
} from '../utils/portalDiscovery';
import { clearPortalSession, setPortalSession } from '../utils/portalSession';

type Stage =
  | { type: 'private' }
  | { type: 'starting' | 'finding' }
  | { type: 'approval'; signIn: PortalSignIn; opened?: boolean; retrying?: boolean }
  | { type: 'servers'; results: PortalBackends; error?: string; connecting?: string }
  | { type: 'error'; message: string };

const PRIMARY_BUTTON =
  'flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-primary-600 px-3 py-2 text-sm font-semibold text-white hover:bg-primary-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-400';
const TEXT_BUTTON = 'rounded px-1 py-1.5 text-xs font-medium text-primary-200 hover:text-white';

interface Props {
  active: boolean;
  setActive: (active: boolean) => void;
  onConnected: () => void;
}

export default function PortalServerConnect({ active, setActive, onConnected }: Props) {
  const [stage, setStage] = useState<Stage>({ type: 'starting' });
  const [address, setAddress] = useState('');
  const selectedHub = useRef<string | undefined>(undefined);
  const attemptRef = useRef<AbortController | null>(null);
  const grantRef = useRef<PortalGrant | null>(null);
  const endpointRef = useRef<PortalEndpoint | null>(null);

  useEffect(() => () => {
    attemptRef.current?.abort();
    grantRef.current = null;
  }, []);

  const connect = async (server: PortalBackend, results: PortalBackends, attempt: AbortController) => {
    setStage({ type: 'servers', results, connecting: server.url });
    const probe = new AbortController();
    const abortProbe = () => probe.abort();
    attempt.signal.addEventListener('abort', abortProbe, { once: true });
    const timeout = window.setTimeout(abortProbe, 8000);
    try {
      const grant = grantRef.current;
      if (!grant || grant.expiresAt <= Date.now()) {
        setStage({ type: 'servers', results, error: 'The Portal sign-in expired. Start a new sign-in.' });
        return;
      }
      const result = await probeServer(server.url, {
        signal: probe.signal, discovery: true, authorization: grant.accessToken,
      });
      if (attempt.signal.aborted) return;
      if (!result.ok) {
        const details = probe.signal.aborted ? 'The server took too long to respond.' : result.error;
        const hint = server.reach === 'tailnet' ? ' Check that you are on its Private VPN.' : '';
        setStage({
          type: 'servers',
          results,
          error: `Could not connect to ${server.name}. ${details ?? ''}${hint}`.trim(),
        });
        return;
      }
      try {
        setPortalSession(server.url, grant.accessToken, grant.expiresAt);
        if (!setApiTarget(server.url, 'portal')) throw new Error('The Portal sign-in expired.');
      } catch {
        clearPortalSession();
        setStage({ type: 'servers', results, error: 'The Portal sign-in expired. Start a new sign-in.' });
        return;
      }
      onConnected();
    } finally {
      window.clearTimeout(timeout);
      attempt.signal.removeEventListener('abort', abortProbe);
    }
  };

  const discover = async (grant: PortalGrant, endpoint: PortalEndpoint, attempt: AbortController) => {
    setStage({ type: 'finding' });
    try {
      const results = await findPortalBackends(grant.accessToken, attempt.signal, endpoint);
      if (attempt.signal.aborted) return;
      if (results.servers.length === 1) await connect(results.servers[0], results, attempt);
      else setStage({ type: 'servers', results });
    } catch {
      if (!attempt.signal.aborted) setStage({
        type: 'servers', results: { servers: [], localOnly: 0 },
        error: 'CI Portal could not list your Hubs. Refresh the list or sign in again.',
      });
    }
  };

  const start = async () => {
    attemptRef.current?.abort();
    grantRef.current = null;
    const attempt = new AbortController();
    attemptRef.current = attempt;
    setStage({ type: 'starting' });
    setActive(true);
    try {
      const signIn = await startPortalSignIn(attempt.signal, selectedHub.current);
      if (attempt.signal.aborted) return;
      setStage({ type: 'approval', signIn });
      const grant = await waitForPortalApproval(signIn, attempt.signal, retrying => {
        if (attempt.signal.aborted) return;
        setStage(current => current.type === 'approval' && current.signIn === signIn
          ? { ...current, retrying } : current);
      });
      if (attempt.signal.aborted) return;
      grantRef.current = grant;
      endpointRef.current = signIn.endpoint;
      await discover(grant, signIn.endpoint, attempt);
    } catch (error) {
      if (!attempt.signal.aborted) {
        setStage({ type: 'error', message: error instanceof TypeError
          ? 'Could not reach CI Portal. Check your connection and try again.'
          : error instanceof Error ? error.message : 'CI Portal sign-in failed.' });
      }
    }
  };

  const cancel = () => {
    attemptRef.current?.abort();
    grantRef.current = null;
    selectedHub.current = undefined;
    setActive(false);
  };

  if (!active) {
    return (
      <>
        <button type="button" onClick={start} className={PRIMARY_BUTTON}>
          <LogIn size={18} aria-hidden="true" /> Sign in with CI Portal
        </button>
        {nativeShell() && (
          <button type="button" className="postcard-secondary w-full" onClick={() => {
            setStage({ type: 'private' });
            setActive(true);
          }}>Sign in to a private Hub</button>
        )}
      </>
    );
  }

  return (
    <section aria-label="CI Portal sign-in" className="space-y-3 rounded-lg border border-gray-700 px-3 py-3">
      {stage.type === 'private' && (
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          selectedHub.current = address;
          void start();
        }}>
          <label className="block text-sm font-semibold text-white">
            Photo server address
            <input type="url" required autoCapitalize="none" autoCorrect="off" spellCheck={false}
              autoComplete="off" value={address} onChange={event => setAddress(event.target.value)}
              placeholder="https://photo.example.org"
              className="mt-2 min-h-11 w-full rounded-md border border-gray-600 bg-gray-950 px-3 text-base font-normal" />
          </label>
          <p className="text-xs text-gray-300">Use the HTTPS address of a Photo server you trust. Connect to its private network first.</p>
          <button type="submit" className={PRIMARY_BUTTON}>Continue with private Hub</button>
        </form>
      )}
      {stage.type === 'approval' && (
        <>
          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-white">Confirm this code in CI Portal</p>
            {stage.signIn.endpoint.nativeOrigin && (
              <p className="break-all text-xs text-gray-300">
                Only approve if you recognize {stage.signIn.endpoint.issuer} and the code matches.
              </p>
            )}
            <p className="select-all font-mono text-lg font-semibold tracking-wider text-primary-200">{stage.signIn.code}</p>
          </div>
          <a
            className={PRIMARY_BUTTON}
            href={stage.signIn.verificationUrl}
            target={nativeShell() === 'android' ? '_self' : '_blank'}
            rel="noopener noreferrer"
            onClick={() => {
              // Android hands this navigation to another browser. Keep polling the
              // original grant even if that browser fails before loading Portal.
              if (nativeShell() === 'android') setStage({ ...stage, opened: true });
            }}
          >
            {stage.opened ? 'Reopen CI Portal' : 'Open CI Portal'} <ExternalLink size={15} aria-hidden="true" />
          </a>
          {stage.opened && (
            <p className="break-words text-xs text-gray-300">
              If the browser didn’t load, reopen it with this code or visit{' '}
              <span className="select-text break-all">{stage.signIn.endpoint.issuer}/device</span>{' '}
              in another browser. Never bypass a certificate warning.
            </p>
          )}
          <p role="status" className="text-xs text-gray-400">
            {stage.retrying ? 'Reconnecting to CI Portal with this code…' : 'Waiting for approval'}
          </p>
        </>
      )}
      {(stage.type === 'starting' || stage.type === 'finding') && (
        <p role="status" className="flex items-center gap-2 text-sm text-gray-200">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          {stage.type === 'starting' ? 'Getting a sign-in code…' : 'Finding your processing servers…'}
        </p>
      )}
      {stage.type === 'error' && (
        <>
          <p role="alert" className="text-sm text-amber-200">{stage.message}</p>
          <button type="button" onClick={start} className={PRIMARY_BUTTON}>Try again</button>
        </>
      )}
      {stage.type === 'servers' && (
        <>
          <h3 className="text-sm font-semibold text-white">
            {stage.connecting
              ? 'Connecting to your processing server'
              : stage.results.servers.length ? 'Choose a processing server' : 'No reachable servers found'}
          </h3>
          {stage.results.localOnly > 0 && (
            <p className="text-xs text-gray-300">Some installs are set to This machine only. Enter an address you can reach from here.</p>
          )}
          {stage.results.servers.length === 0 && !stage.results.localOnly && !stage.error && (
            <p className="text-xs text-gray-300">CI Portal found no Photo Time Machine installs on your paired Hubs.</p>
          )}
          {stage.error && <p role="alert" className="text-sm text-amber-200">{stage.error}</p>}
          {stage.connecting && <p role="status" className="text-xs text-gray-300">Checking the server…</p>}
          {stage.results.servers.map((server) => (
            <button
              key={server.url}
              type="button"
              disabled={Boolean(stage.connecting)}
              onClick={() => {
                if (attemptRef.current) void connect(server, stage.results, attemptRef.current);
              }}
              className="flex min-h-12 w-full items-center gap-2 rounded-md border border-gray-700 px-2.5 py-2 text-left text-sm text-white hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-400 disabled:opacity-60"
            >
              <Server size={16} className="shrink-0 text-primary-300" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block break-words font-medium">{server.name}</span>
                <span className="block break-all text-xs text-gray-400">
                  {new URL(server.url).host}{server.reach === 'tailnet' && ' · Private VPN'}
                </span>
              </span>
            </button>
          ))}
          {!stage.connecting && <div className="postcard-row-actions">
            <button type="button" className="postcard-secondary" onClick={() => {
              const grant = grantRef.current;
              const endpoint = endpointRef.current;
              const attempt = attemptRef.current;
              if (!grant || !endpoint || !attempt || grant.expiresAt <= Date.now()) void start();
              else void discover(grant, endpoint, attempt);
            }}>Refresh Hubs</button>
            <button type="button" className={TEXT_BUTTON} onClick={start}>Sign in again</button>
          </div>}
        </>
      )}
      <button type="button" onClick={cancel} className={TEXT_BUTTON}>
        {stage.type === 'private' || selectedHub.current !== undefined ? 'Back to connection options' : 'Enter a server address instead'}
      </button>
    </section>
  );
}
