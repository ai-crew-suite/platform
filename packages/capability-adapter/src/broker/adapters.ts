/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import type {
  CredentialIntent,
  CredentialLease,
  CredentialExchangeAdapter,
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';

/** Vendor-neutral OAuth code/refresh/revoke result. */
export interface ExchangedCredential {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly providerAccountId: string;
  readonly expiresAt: Date;
  readonly grantedScopes: readonly string[];
}

/** Pending OAuth/re-consent state bound to the connector revision and caller. */
export interface OAuthRevisionPin {
  readonly tenantId: TenantRef;
  readonly principalId: PrincipalRef;
  readonly connectorId: string;
  readonly connectorRevisionDigest: string;
  readonly requestedScopes: readonly string[];
  readonly callbackNonce: string;
  readonly expiresAt: Date;
  readonly providerAccountId?: string;
}

/** Live access check callback used before OAuth callbacks and resume. */
export type PermissionsReverifier = (
  tenantId: TenantRef,
  principalId: PrincipalRef,
  connectorId: string,
) => Promise<boolean>;

/** Durable in-memory pin registry fallback for tests and local composition. */
export class OAuthRevisionPinStore {
  private readonly flows = new Map<string, OAuthRevisionPin>();

  public constructor(private readonly reverify: PermissionsReverifier) {}

  /** Creates a nonce-bound, revision-pinned flow. */
  public create(flow: OAuthRevisionPin): void {
    this.flows.set(`${flow.tenantId}:${flow.principalId.kind}:${flow.callbackNonce}`, flow);
  }

  /** Verifies live access and all callback/revision pins. */
  public async complete(
    input: OAuthRevisionPin & { readonly providerAccountId: string },
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch'> {
    const key = `${input.tenantId}:${input.principalId.kind}:${input.callbackNonce}`;
    const pinned = this.flows.get(key);
    if (!pinned) return 'flow_mismatch';
    if (Date.now() >= pinned.expiresAt.getTime()) {
      this.flows.delete(key);
      return 'expired';
    }
    if (
      pinned.connectorId !== input.connectorId ||
      pinned.connectorRevisionDigest !== input.connectorRevisionDigest ||
      JSON.stringify(pinned.requestedScopes) !== JSON.stringify(input.requestedScopes)
    ) return 'connector_changed';
    if (!await this.reverify(pinned.tenantId, pinned.principalId, pinned.connectorId)) {
      return 'flow_mismatch';
    }
    if (pinned.providerAccountId &&
        pinned.providerAccountId !== input.providerAccountId) {
      return 'account_mismatch';
    }
    this.flows.delete(key);
    return 'completed';
  }
}

type FetchLike = (
  input: string,
  init?: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
  },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly json: () => Promise<unknown>;
  readonly text: () => Promise<string>;
}>;

function expiresFromNow(seconds: number): Date {
  return new Date(Date.now() + (Number.isFinite(seconds) ? seconds : 3600) * 1000);
}

/** Shared HTTP options for GitHub and Atlassian exchange adapters. */
export interface OAuthAdapterOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchImpl?: FetchLike;
  readonly clock?: () => number;
}

/** GitHub OAuth and user-token account adapter. */
export class GitHubCredentialExchangeAdapter implements CredentialExchangeAdapter {
  public readonly providerId = 'github';
  private readonly fetchImpl: FetchLike;

  public constructor(private readonly options: OAuthAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch as unknown as FetchLike;
  }

  /** Exchanges an authorization code and verifies the linked GitHub identity. */
  public async exchangeCode(input: {
    readonly code: string;
    readonly redirectUri: string;
  }): Promise<ExchangedCredential> {
    const response = await this.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
      }),
    });
    if (!response.ok) throw new Error('GITHUB_CODE_EXCHANGE_FAILED');
    const token = await response.json() as {
      readonly access_token?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly scope?: string;
      readonly error?: string;
    };
    if (!token.access_token || token.error) throw new Error('GITHUB_CODE_EXCHANGE_FAILED');
    const account = await this.lookupAccount(token.access_token);
    this.verifyScopes(token.scope?.split(/[,\s]+/) ?? [], ['repo'], false);
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      providerAccountId: account,
      expiresAt: expiresFromNow(token.expires_in ?? 28800),
      grantedScopes: token.scope?.split(/[,\s]+/) ?? [],
    };
  }

  /** Rotates a GitHub refresh grant. */
  public async refreshToken(refreshToken: string): Promise<ExchangedCredential> {
    const response = await this.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });
    if (!response.ok) throw new Error('GITHUB_REFRESH_FAILED');
    const token = await response.json() as {
      readonly access_token?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly scope?: string;
      readonly error?: string;
    };
    if (!token.access_token || token.error) throw new Error('GITHUB_REFRESH_FAILED');
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      providerAccountId: await this.lookupAccount(token.access_token),
      expiresAt: expiresFromNow(token.expires_in ?? 28800),
      grantedScopes: token.scope?.split(/[,\s]+/) ?? [],
    };
  }

  /** Looks up the canonical GitHub account ID. */
  public async lookupAccount(accessToken: string): Promise<string> {
    const response = await this.fetchImpl('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error('GITHUB_ACCOUNT_LOOKUP_FAILED');
    const account = await response.json() as { readonly id?: number };
    if (!account.id) throw new Error('GITHUB_ACCOUNT_LOOKUP_FAILED');
    return String(account.id);
  }

  /** Verifies required scopes against a provider grant. */
  public verifyScopes(granted: readonly string[], required: readonly string[], exact = false): boolean {
    const result = required.every(scope => granted.includes(scope));
    if (exact && granted.length !== required.length) return false;
    return result;
  }

  /** Revokes a GitHub OAuth grant upstream. */
  public async revoke(accessToken: string): Promise<void> {
    const credentials = Buffer.from(`${this.options.clientId}:${this.options.clientSecret}`).toString('base64');
    await this.fetchImpl('https://api.github.com/applications/revoke', {
      method: 'DELETE',
      headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken }),
    });
  }

  public async exchange(_intent: CredentialIntent, _signal: AbortSignal): Promise<CredentialLease> {
    return { status: 'denied', reason: 'standing_not_permitted' };
  }
}

/** Atlassian OAuth and Jira/Confluence account adapter. */
export class AtlassianCredentialExchangeAdapter implements CredentialExchangeAdapter {
  public readonly providerId = 'atlassian';
  private readonly fetchImpl: FetchLike;

  public constructor(private readonly options: OAuthAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch as unknown as FetchLike;
  }

  public async exchangeCode(input: {
    readonly code: string;
    readonly redirectUri: string;
  }): Promise<ExchangedCredential> {
    const response = await this.fetchImpl('https://auth.atlassian.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
      }),
    });
    if (!response.ok) throw new Error('ATLASSIAN_CODE_EXCHANGE_FAILED');
    const token = await response.json() as {
      readonly access_token?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly scope?: string;
    };
    if (!token.access_token) throw new Error('ATLASSIAN_CODE_EXCHANGE_FAILED');
    const account = await this.lookupAccount(token.access_token);
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      providerAccountId: account,
      expiresAt: expiresFromNow(token.expires_in ?? 3600),
      grantedScopes: token.scope?.split(/\s+/) ?? [],
    };
  }

  public async refreshToken(refreshToken: string): Promise<ExchangedCredential> {
    const response = await this.fetchImpl('https://auth.atlassian.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        refresh_token: refreshToken,
      }),
    });
    if (!response.ok) throw new Error('ATLASSIAN_REFRESH_FAILED');
    const token = await response.json() as {
      readonly access_token?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly scope?: string;
    };
    if (!token.access_token) throw new Error('ATLASSIAN_REFRESH_FAILED');
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      providerAccountId: await this.lookupAccount(token.access_token),
      expiresAt: expiresFromNow(token.expires_in ?? 3600),
      grantedScopes: token.scope?.split(/\s+/) ?? [],
    };
  }

  public async lookupAccount(accessToken: string): Promise<string> {
    const response = await this.fetchImpl('https://api.atlassian.com/me', {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('ATLASSIAN_ACCOUNT_LOOKUP_FAILED');
    const account = await response.json() as { readonly account_id?: string };
    if (!account.account_id) throw new Error('ATLASSIAN_ACCOUNT_LOOKUP_FAILED');
    return account.account_id;
  }

  public verifyScopes(granted: readonly string[], required: readonly string[], exact = false): boolean {
    const result = required.every(scope => granted.includes(scope));
    if (exact && granted.length !== required.length) return false;
    return result;
  }

  public async revoke(_accessToken: string): Promise<void> {
    throw new Error('ATLASSIAN_UPSTREAM_REVOCATION_UNSUPPORTED');
  }

  public async exchange(_intent: CredentialIntent, _signal: AbortSignal): Promise<CredentialLease> {
    return { status: 'denied', reason: 'standing_not_permitted' };
  }
}
