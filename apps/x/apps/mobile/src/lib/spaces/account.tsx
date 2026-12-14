import { listAccountOrgs } from '@x/spaces-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearSpacesCache } from '@/lib/spaces/cache';
import { resetDirectory } from '@/lib/spaces/directory';
import { keep } from '@/lib/spaces/keep';
import { resetChartStore } from '@/lib/spaces/chart';
import { resetTaskStore } from '@/lib/spaces/tasks';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ACCOUNT_API_URL, APEX_URL } from './endpoints';
import { danceForTokens, discoverIssuer, refreshTokens, type SpacesTokens } from './oauth';
import { registerWithHarbor, unregisterFromHarbor } from '@/lib/push';

// Spaces account state: ONE sign-in against the deployment's AS (discovered
// from the apex), tokens in the keychain, orgs from apex GET /v1/orgs.
// Tokens are realm-generic — the same access token works at every org.

export { ACCOUNT_API_URL, APEX_URL };

const ACCOUNT_KEY = 'rowboat.spaces.account.v1';
/** Last-seen org list — painted instantly on launch, refreshed in the background. */
const ORGS_CACHE_KEY = 'rowboat.spaces.orgs.v1';

export interface SpacesOrg {
  id: string;
  name: string;
  /** host, e.g. rowboat.spaces.x.rowboatlabs.com */
  address: string;
  memberId: string;
  displayName: string;
  role: string;
}

interface StoredAccount {
  issuer: string;
  clientId: string;
  tokens: SpacesTokens;
}

export type SpacesAccountStatus = 'loading' | 'signedOut' | 'signedIn';

interface SpacesAccount {
  status: SpacesAccountStatus;
  /** null until the first fetch answers — render a spinner, not an empty state. */
  orgs: SpacesOrg[] | null;
  orgsError: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  /**
   * Request account deletion (App Store 5.1.1(v)), then sign out locally.
   * Resolves to the date the account is gone by. Throws with a readable
   * message when a server refuses.
   */
  deleteAccount: () => Promise<{ deleteBy: string }>;
  refreshOrgs: () => Promise<void>;
  /** Fresh bearer for Harbor calls (auto-refreshes near expiry). */
  getAccessToken: (opts?: { forceRefresh?: boolean }) => Promise<string>;
}

const Ctx = createContext<SpacesAccount | null>(null);
// Apart from the account (2026-12-14): the account is a new object whenever the
// org list is read, and a client built on it was rebuilt with it, so every
// open screen loaded everything again. This never changes.
const TokenCtx = createContext<SpacesAccount['getAccessToken'] | null>(null);

export function SpacesAccountProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SpacesAccountStatus>('loading');
  const [orgs, setOrgs] = useState<SpacesOrg[] | null>(null);
  const [orgsError, setOrgsError] = useState<string | null>(null);
  const accountRef = useRef<StoredAccount | null>(null);

  useEffect(() => {
    void (async () => {
      const raw = await SecureStore.getItemAsync(ACCOUNT_KEY).catch(() => null);
      if (raw) {
        accountRef.current = JSON.parse(raw) as StoredAccount;
        // Paint the cached orgs immediately; refreshOrgs replaces them.
        const cached = await AsyncStorage.getItem(ORGS_CACHE_KEY).catch(() => null);
        if (cached) setOrgs((prev) => prev ?? (JSON.parse(cached) as SpacesOrg[]));
        setStatus('signedIn');
      } else {
        setStatus('signedOut');
      }
    })();
  }, []);

  const persist = useCallback(async (account: StoredAccount | null) => {
    accountRef.current = account;
    if (account) await SecureStore.setItemAsync(ACCOUNT_KEY, JSON.stringify(account));
    else await SecureStore.deleteItemAsync(ACCOUNT_KEY).catch(() => {});
  }, []);

  const refreshing = useRef<Promise<string> | null>(null);
  const getAccessToken = useCallback(async (opts?: { forceRefresh?: boolean }): Promise<string> => {
    const account = accountRef.current;
    if (!account) throw new Error('not signed in');
    const nearExpiry = account.tokens.expiresAt - Date.now() < 60_000;
    if (!opts?.forceRefresh && !nearExpiry) return account.tokens.access;
    // One refresh at a time (2026-12-14): after expiry every request and
    // socket asks at once, and with rotating refresh tokens all but the first
    // would spend a token the first already replaced, and fail.
    if (!refreshing.current) {
      refreshing.current = (async () => {
        const tokens = await refreshTokens(account.issuer, account.clientId, account.tokens.refresh);
        await persist({ ...account, tokens });
        return tokens.access;
      })().finally(() => {
        refreshing.current = null;
      });
    }
    return refreshing.current;
  }, [persist]);

  const refreshOrgs = useCallback(async () => {
    if (!accountRef.current) return;
    setOrgsError(null);
    try {
      const token = await getAccessToken();
      const listed = await listAccountOrgs<SpacesOrg>(APEX_URL, { headers: { authorization: `Bearer ${token}` } });
      setOrgs((prev) => keep(prev, listed));
      void AsyncStorage.setItem(ORGS_CACHE_KEY, JSON.stringify(listed)).catch(() => {});
      // Each org's Harbor is the push sender (PUSH_PLAN.md) — re-register on
      // every refresh: idempotent, and it keeps token + level current.
      void registerWithHarbor(listed, getAccessToken).catch(() => {});
    } catch (err) {
      setOrgsError(err instanceof Error ? err.message : String(err));
    }
  }, [getAccessToken]);

  useEffect(() => {
    if (status === 'signedIn') void refreshOrgs();
  }, [status, refreshOrgs]);

  const signIn = useCallback(async () => {
    const issuer = await discoverIssuer(APEX_URL);
    if (!issuer) throw new Error('the Spaces server names no authorization server');
    const result = await danceForTokens(issuer);
    await persist(result);
    setStatus('signedIn');
  }, [persist]);

  const signOut = useCallback(async () => {
    // Forget this device's push token on every org BEFORE the tokens go —
    // otherwise the phone keeps buzzing for an account it no longer shows.
    if (orgs?.length) await unregisterFromHarbor(orgs, getAccessToken).catch(() => {});
    await persist(null);
    void AsyncStorage.removeItem(ORGS_CACHE_KEY).catch(() => {});
    void clearSpacesCache();
    resetDirectory();
    // The task and chart stores hold titles and texts too (2026-12-01).
    resetTaskStore();
    resetChartStore();
    setOrgs(null);
    setOrgsError(null);
    setStatus('signedOut');
  }, [persist, orgs, getAccessToken]);

  // Account deletion, minimal v1 (2026-10-08, revised 2026-10-13). Two
  // calls, Spaces first while the login still works: the apex deactivates
  // you in every org (out of every space, name kept on what you wrote, push
  // tokens gone), then rowboatx-backend bans the login, records the request
  // and emails the date. The account and its data are deleted by hand before
  // that date. Both calls are idempotent, so a retry after a failure is safe.
  const deleteAccount = useCallback(async () => {
    const token = await getAccessToken();
    const headers = { authorization: `Bearer ${token}` };
    const apex = await fetch(`${APEX_URL}/v1/me`, { method: 'DELETE', headers });
    if (!apex.ok) throw new Error(`Couldn't remove you from your orgs (${apex.status}). Please try again.`);
    const res = await fetch(`${ACCOUNT_API_URL}/v1/account`, { method: 'DELETE', headers });
    if (res.status === 404) throw new Error("Account deletion isn't available yet. Please try again later.");
    if (!res.ok) {
      const detail = await res.json().then((j: { message?: string; error?: string }) => j.message ?? j.error).catch(() => undefined);
      throw new Error(detail ?? `Couldn't delete your account (${res.status}). Please try again.`);
    }
    const { deleteBy } = (await res.json()) as { deleteBy: string };
    await signOut();
    return { deleteBy };
  }, [getAccessToken, signOut]);

  const value = useMemo(
    () => ({ status, orgs, orgsError, signIn, signOut, deleteAccount, refreshOrgs, getAccessToken }),
    [status, orgs, orgsError, signIn, signOut, deleteAccount, refreshOrgs, getAccessToken],
  );
  return (
    <TokenCtx.Provider value={getAccessToken}>
      <Ctx.Provider value={value}>{children}</Ctx.Provider>
    </TokenCtx.Provider>
  );
}

/** The bearer alone, for a client or an image: nothing that uses it redraws when the org list is read. */
export function useSpacesToken(): SpacesAccount['getAccessToken'] {
  const getAccessToken = useContext(TokenCtx);
  if (!getAccessToken) throw new Error('useSpacesToken outside SpacesAccountProvider');
  return getAccessToken;
}

export function useSpacesAccount(): SpacesAccount {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSpacesAccount outside SpacesAccountProvider');
  return ctx;
}
