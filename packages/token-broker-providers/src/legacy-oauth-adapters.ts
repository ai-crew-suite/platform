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
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  AuthorizationCodeExchangeRequest,
  BrokerCredentialProvider,
  BrokerExchangeContext,
  ProviderCredentialLease,
  ProviderGrant,
  ProviderGrantRefreshResult,
  RefreshCredentialRequest,
  RevokeGrantRequest,
} from '@ai-crew-suite/token-broker-runtime';

/** Deprecated P11 compatibility credential shape. */
export interface ExchangedCredential extends ProviderGrant {}

interface LegacyOAuthRevisionPin {
  readonly tenantId: TenantRef;
  readonly principalId: PrincipalRef;
  readonly connectorId: string;
  readonly connectorRevisionDigest: string;
  readonly requestedScopes: readonly string[];
  readonly callbackNonce: string;
  readonly expiresAt: Date;
  readonly providerAccountId?: string;
}

/** Deprecated P11 compatibility callback revision pin. */
export type OAuthRevisionPin = LegacyOAuthRevisionPin;

/** Live access check callback retained for the compatibility pin store. */
export type PermissionsReverifier = (
  tenantId: TenantRef,
  principalId: PrincipalRef,
  connectorId: string,
) => Promise<boolean>;

/** Deprecated in-memory callback pin store retained only for P11 compatibility. */
export class OAuthRevisionPinStore {
  private readonly flows = new Map<string, OAuthRevisionPin>();

  public constructor(private readonly reverify: PermissionsReverifier) {}

  /** Creates a nonce-bound, revision-pinned compatibility flow. */
  public create(flow: OAuthRevisionPin): void {
    this.flows.set(
      `${flow.tenantId}:${this.principalKey(flow.principalId)}:${flow.callbackNonce}`,
      flow,
    );
  }

  /** Completes a flow only after exact revision, scope, account, and access checks. */
  public async complete(
    input: OAuthRevisionPin & { readonly providerAccountId: string },
  ): Promise<
    'completed' |
    'flow_mismatch' |
    'connector_changed' |
    'expired' |
    'account_mismatch'
  > {
    const key =
      `${input.tenantId}:${this.principalKey(input.principalId)}:${input.callbackNonce}`;
    const pinned = this.flows.get(key);
    if (!pinned) {
      return 'flow_mismatch';
    }
    if (Date.now() >= pinned.expiresAt.getTime()) {
      this.flows.delete(key);
      return 'expired';
    }
    if (
      pinned.connectorId !== input.connectorId ||
      pinned.connectorRevisionDigest !== input.connectorRevisionDigest ||
      JSON.stringify(pinned.requestedScopes) !==
        JSON.stringify(input.requestedScopes)
    ) {
      return 'connector_changed';
    }
    if (
      !await this.reverify(
        pinned.tenantId,
        pinned.principalId,
        pinned.connectorId,
      )
    ) {
      return 'flow_mismatch';
    }
    if (
      pinned.providerAccountId &&
      pinned.providerAccountId !== input.providerAccountId
    ) {
      return 'account_mismatch';
    }
    this.flows.delete(key);
    return 'completed';
  }

  private principalKey(principal: PrincipalRef): string {
    return principal.kind === 'user'
      ? `user:${principal.entityRef}`
      : `service:${principal.servicePrincipalId}`;
  }
}

type FetchResponse = {
  readonly ok: boolean;
  readonly status: number;
  readonly json: () => Promise<unknown>;
  readonly text: () => Promise<string>;
};

type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<FetchResponse>;

interface OAuthToken {
  readonly access_token?: unknown;
  readonly refresh_token?: unknown;
  readonly expires_in?: unknown;
  readonly scope?: unknown;
  readonly error?: unknown;
}

interface AccountRecord {
  readonly id?: unknown;
  readonly account_id?: unknown;
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function tokenPayload(value: unknown): OAuthToken | undefined {
  const candidate = record(value);
  if (!candidate) {
    return undefined;
  }
  return {
    access_token: candidate['access_token'],
    refresh_token: candidate['refresh_token'],
    expires_in: candidate['expires_in'],
    scope: candidate['scope'],
    error: candidate['error'],
  };
}

function accountPayload(value: unknown): AccountRecord | undefined {
  const candidate = record(value);
  if (!candidate) {
    return undefined;
  }
  return {
    id: candidate['id'],
    account_id: candidate['account_id'],
  };
}

function tokenSeconds(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0
    ? value
    : undefined;
}

/** Shared options for deprecated GitHub and Atlassian compatibility adapters. */
export interface OAuthAdapterOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchImpl?: FetchLike;
  readonly clock?: () => number;
}

interface LegacyCodeExchangeInput {
  readonly code: string;
  readonly redirectUri: string;
}

function isRuntimeCodeInput(
  input: AuthorizationCodeExchangeRequest | LegacyCodeExchangeInput,
): input is AuthorizationCodeExchangeRequest {
  return 'authorizationCode' in input;
}

abstract class LegacyOAuthProvider implements BrokerCredentialProvider {
  public abstract readonly providerType: string;
  protected readonly fetchImpl: FetchLike;

  protected constructor(protected readonly options: OAuthAdapterOptions) {
    this.fetchImpl = options.fetchImpl ?? (async (input, init) =>
      fetch(input, init));
  }

  public abstract exchangeCode(
    input: AuthorizationCodeExchangeRequest | LegacyCodeExchangeInput,
    signal?: AbortSignal,
  ): Promise<ProviderGrant>;

  public abstract refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult>;

  public abstract revokeGrant(
    input: RevokeGrantRequest,
    signal: AbortSignal,
  ): Promise<'revoked' | 'already_revoked' | 'unsupported'>;

  /** Fails closed because P5 owns actual intent-to-provider implementations. */
  public async exchangeIntent(
    _input: CredentialIntent,
    _context: BrokerExchangeContext,
    _signal: AbortSignal,
  ): Promise<ProviderCredentialLease> {
    throw new TypeError('TOKEN_BROKER_LEGACY_PROVIDER_INTENT_UNSUPPORTED');
  }

  protected now(): Date {
    return new Date(this.options.clock?.() ?? Date.now());
  }
}

/** Deprecated P11 GitHub compatibility adapter; it is not P5 conformance code. */
export class GitHubCredentialExchangeAdapter extends LegacyOAuthProvider {
  public readonly providerType = 'github';
  public readonly providerId = 'github';

  public constructor(options: OAuthAdapterOptions) {
    super(options);
  }

  /** Exchanges a GitHub code using pinned compatibility endpoints. */
  public override async exchangeCode(
    input: AuthorizationCodeExchangeRequest | LegacyCodeExchangeInput,
    signal?: AbortSignal,
  ): Promise<ProviderGrant> {
    const code = isRuntimeCodeInput(input) ? input.authorizationCode : input.code;
    const tokenUrl = isRuntimeCodeInput(input)
      ? input.providerInstance.tokenUrl
      : 'https://github.com/login/oauth/access_token';
    const response = await this.fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        code,
        redirect_uri: input.redirectUri,
      }),
      signal,
    });
    if (!response.ok) {
      throw new TypeError('TOKEN_BROKER_LEGACY_CODE_EXCHANGE_FAILED');
    }
    const token = tokenPayload(await response.json());
    const accessToken = stringValue(token?.access_token);
    if (!token || !accessToken || token.error !== undefined) {
      throw new TypeError('TOKEN_BROKER_LEGACY_CODE_EXCHANGE_FAILED');
    }
    const grantedScopes = stringValue(token.scope)?.split(/[,\s]+/) ?? [];
    const issuedAt = this.now();
    return {
      accessToken,
      ...(stringValue(token.refresh_token) === undefined
        ? {}
        : { refreshToken: stringValue(token.refresh_token) }),
      tokenType: 'Bearer',
      providerAccountId: await this.lookupAccount(accessToken),
      issuedAt,
      expiresAt: new Date(
        issuedAt.getTime() + tokenSeconds(token.expires_in, 28_800) * 1000,
      ),
      grantedScopes: Object.freeze(grantedScopes),
    };
  }

  /** Deprecated string-only refresh seam retained for compatibility tests. */
  public async refreshToken(refreshToken: string): Promise<ProviderGrant> {
    const result = await this.refresh({
      refreshToken,
      tokenUrl: 'https://github.com/login/oauth/access_token',
      signal: undefined,
    });
    if (!result.ok) {
      throw new TypeError('TOKEN_BROKER_LEGACY_REFRESH_FAILED');
    }
    return result.grant;
  }

  /** Executes a protocol-classified runtime refresh. */
  public override async refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult> {
    try {
      const tokenUrl = input.providerInstance.configKind === 'broker-oauth2'
        ? input.providerInstance.tokenUrl
        : 'https://github.com/login/oauth/access_token';
      const result = await this.refresh({
        refreshToken: input.refreshToken,
        tokenUrl,
        signal,
      });
      if (!result.ok) {
        return result.status === 401
          ? { status: 'access_lost', cause: 'refresh_rejected' }
          : result.status === 403
            ? { status: 'insufficient_permission', missingScopes: [] }
            : { status: 'transient_failure' };
      }
      return { status: 'rotated', grant: result.grant };
    } catch {
      return { status: 'transient_failure' };
    }
  }

  /** Revokes a GitHub grant or returns unsupported for a mismatched config. */
  public override async revokeGrant(
    input: RevokeGrantRequest,
    signal: AbortSignal,
  ): Promise<'revoked' | 'already_revoked' | 'unsupported'> {
    if (input.providerInstance.configKind !== 'broker-oauth2' ||
        !input.providerInstance.revocationUrl) {
      return 'unsupported';
    }
    const response = await this.fetchImpl(input.providerInstance.revocationUrl, {
      method: 'DELETE',
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${this.options.clientId}:${this.options.clientSecret}`,
        ).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ access_token: input.accessToken }),
      signal,
    });
    return response.ok ? 'revoked' : 'already_revoked';
  }

  /** Verifies a closed required-scope subset. */
  public verifyScopes(
    granted: readonly string[],
    required: readonly string[],
    exact = false,
  ): boolean {
    const subset = required.every(scope => granted.includes(scope));
    return subset && (!exact || granted.length === required.length);
  }

  /** Looks up the canonical GitHub account identifier. */
  public async lookupAccount(accessToken: string): Promise<string> {
    const response = await this.fetchImpl('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
      },
    });
    if (!response.ok) {
      throw new TypeError('TOKEN_BROKER_LEGACY_ACCOUNT_FAILED');
    }
    const account = accountPayload(await response.json());
    if (typeof account?.id !== 'number') {
      throw new TypeError('TOKEN_BROKER_LEGACY_ACCOUNT_FAILED');
    }
    return String(account.id);
  }

  /** Deprecated direct revocation method. */
  public async revoke(accessToken: string): Promise<void> {
    const credentials = Buffer.from(
      `${this.options.clientId}:${this.options.clientSecret}`,
    ).toString('base64');
    await this.fetchImpl('https://api.github.com/applications/revoke', {
      method: 'DELETE',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ access_token: accessToken }),
    });
  }

  private async refresh(input: {
    readonly refreshToken: string;
    readonly tokenUrl: string;
    readonly signal: AbortSignal | undefined;
  }): Promise<
    | { readonly ok: true; readonly grant: ProviderGrant }
    | { readonly ok: false; readonly status: number }
  > {
    const response = await this.fetchImpl(input.tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: input.refreshToken,
      }),
      signal: input.signal,
    });
    if (!response.ok) {
      return { ok: false, status: response.status };
    }
    const token = tokenPayload(await response.json());
    const accessToken = stringValue(token?.access_token);
    if (!token || !accessToken || token.error !== undefined) {
      return { ok: false, status: 400 };
    }
    const grantedScopes = stringValue(token.scope)?.split(/[,\s]+/) ?? [];
    const issuedAt = this.now();
    return {
      ok: true,
      grant: {
        accessToken,
        ...(stringValue(token.refresh_token) === undefined
          ? {}
          : { refreshToken: stringValue(token.refresh_token) }),
        tokenType: 'Bearer',
        providerAccountId: await this.lookupAccount(accessToken),
        issuedAt,
        expiresAt: new Date(
          issuedAt.getTime() + tokenSeconds(token.expires_in, 28_800) * 1000,
        ),
        grantedScopes: Object.freeze(grantedScopes),
      },
    };
  }
}

/** Deprecated P11 Atlassian compatibility adapter; it is not P5 conformance. */
export class AtlassianCredentialExchangeAdapter extends LegacyOAuthProvider {
  public readonly providerType = 'atlassian';
  public readonly providerId = 'atlassian';

  public constructor(options: OAuthAdapterOptions) {
    super(options);
  }

  /** Exchanges an Atlassian authorization code. */
  public override async exchangeCode(
    input: AuthorizationCodeExchangeRequest | LegacyCodeExchangeInput,
    signal?: AbortSignal,
  ): Promise<ProviderGrant> {
    const tokenUrl = isRuntimeCodeInput(input)
      ? input.providerInstance.tokenUrl
      : 'https://auth.atlassian.com/oauth/token';
    const response = await this.fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        code: isRuntimeCodeInput(input) ? input.authorizationCode : input.code,
        redirect_uri: input.redirectUri,
      }),
      signal,
    });
    if (!response.ok) {
      throw new TypeError('TOKEN_BROKER_LEGACY_CODE_EXCHANGE_FAILED');
    }
    const token = tokenPayload(await response.json());
    const accessToken = stringValue(token?.access_token);
    if (!token || !accessToken) {
      throw new TypeError('TOKEN_BROKER_LEGACY_CODE_EXCHANGE_FAILED');
    }
    const issuedAt = this.now();
    return {
      accessToken,
      ...(stringValue(token.refresh_token) === undefined
        ? {}
        : { refreshToken: stringValue(token.refresh_token) }),
      tokenType: 'Bearer',
      providerAccountId: await this.lookupAccount(accessToken),
      issuedAt,
      expiresAt: new Date(
        issuedAt.getTime() + tokenSeconds(token.expires_in, 3600) * 1000,
      ),
      grantedScopes: Object.freeze(
        stringValue(token.scope)?.split(/\s+/) ?? [],
      ),
    };
  }

  /** Deprecated direct refresh compatibility operation. */
  public async refreshToken(refreshToken: string): Promise<ProviderGrant> {
    const result = await this.refresh(
      refreshToken,
      'https://auth.atlassian.com/oauth/token',
      undefined,
    );
    if (!result.ok) {
      throw new TypeError('TOKEN_BROKER_LEGACY_REFRESH_FAILED');
    }
    return result.grant;
  }

  /** Executes one exact runtime refresh request. */
  public override async refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult> {
    try {
      const tokenUrl = input.providerInstance.configKind === 'broker-oauth2'
        ? input.providerInstance.tokenUrl
        : 'https://auth.atlassian.com/oauth/token';
      const result = await this.refresh(
        input.refreshToken,
        tokenUrl,
        signal,
      );
      if (!result.ok) {
        return result.status === 401
          ? { status: 'access_lost', cause: 'refresh_rejected' }
          : result.status === 403
            ? { status: 'insufficient_permission', missingScopes: [] }
            : { status: 'transient_failure' };
      }
      return { status: 'rotated', grant: result.grant };
    } catch {
      return { status: 'transient_failure' };
    }
  }

  /** Atlassian compatibility revocation remains unsupported. */
  public override async revokeGrant(
    _input: RevokeGrantRequest,
    _signal: AbortSignal,
  ): Promise<'revoked' | 'already_revoked' | 'unsupported'> {
    return 'unsupported';
  }

  /** Looks up the canonical Atlassian account identifier. */
  public async lookupAccount(accessToken: string): Promise<string> {
    const response = await this.fetchImpl('https://api.atlassian.com/me', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new TypeError('TOKEN_BROKER_LEGACY_ACCOUNT_FAILED');
    }
    const account = accountPayload(await response.json());
    const accountId = stringValue(account?.account_id);
    if (!accountId) {
      throw new TypeError('TOKEN_BROKER_LEGACY_ACCOUNT_FAILED');
    }
    return accountId;
  }

  /** Verifies a closed required-scope subset. */
  public verifyScopes(
    granted: readonly string[],
    required: readonly string[],
    exact = false,
  ): boolean {
    const subset = required.every(scope => granted.includes(scope));
    return subset && (!exact || granted.length === required.length);
  }

  /** Deprecated unsupported direct revocation. */
  public async revoke(_accessToken: string): Promise<void> {
    throw new TypeError('ATLASSIAN_UPSTREAM_REVOCATION_UNSUPPORTED');
  }

  private async refresh(
    refreshToken: string,
    tokenUrl: string,
    signal: AbortSignal | undefined,
  ): Promise<
    | { readonly ok: true; readonly grant: ProviderGrant }
    | { readonly ok: false; readonly status: number }
  > {
    const response = await this.fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        refresh_token: refreshToken,
      }),
      signal,
    });
    if (!response.ok) {
      return { ok: false, status: response.status };
    }
    const token = tokenPayload(await response.json());
    const accessToken = stringValue(token?.access_token);
    if (!token || !accessToken) {
      return { ok: false, status: 400 };
    }
    const issuedAt = this.now();
    return {
      ok: true,
      grant: {
        accessToken,
        ...(stringValue(token.refresh_token) === undefined
          ? {}
          : { refreshToken: stringValue(token.refresh_token) }),
        tokenType: 'Bearer',
        providerAccountId: await this.lookupAccount(accessToken),
        issuedAt,
        expiresAt: new Date(
          issuedAt.getTime() + tokenSeconds(token.expires_in, 3600) * 1000,
        ),
        grantedScopes: Object.freeze(
          stringValue(token.scope)?.split(/\s+/) ?? [],
        ),
      },
    };
  }
}
