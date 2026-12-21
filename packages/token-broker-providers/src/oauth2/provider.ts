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
import {
  assertRequiredScopeCeiling,
  assertProviderDispatch,
  ProviderOperationDeadline,
  type ProviderInstanceRegistry,
  type AuthorizationCodeExchangeRequest,
  type BrokerClock,
  type BrokerCredentialProvider,
  type BrokerExchangeContext,
  type ProviderCredentialLease,
  type ProviderGrant,
  type ProviderGrantRefreshResult,
  type RefreshCredentialRequest,
  type ResolvedBrokerOAuth2ProviderInstanceConfig,
  type RevokeGrantRequest,
  type ServiceCredentialRequest,
  type TimeoutScheduler,
} from '@ai-crew-suite/token-broker-runtime';
import { standingKind, type CredentialIntent } from '@ai-crew-suite/workflow-core';
import { discoverProviderAccount } from './account-discovery.js';
import {
  assertDialectConfiguration,
  resolveOAuth2Dialect,
  type OAuth2Dialect,
} from './dialects.js';
import { OAuth2ProviderError } from './errors.js';
import {
  OAuth2NativeHttpClient,
  type OAuth2HttpClient,
  type OAuth2HttpResult,
} from './http-client.js';
import { extractBoundedPath } from './path.js';

const maximumFormValueLength = 16_384;
const maximumTokenResponseBytes = 65_536;
const maximumRetryAfterSeconds = 300;

/** Exact broker-local client secret lookup request. */
export interface OAuth2ClientSecretRequest {
  readonly providerInstanceId: string;
  readonly clientSecretRef: string;
}

/** Injected broker-local client secret resolver. */
export interface OAuth2ClientSecretResolver {
  resolve(
    input: OAuth2ClientSecretRequest,
    signal: AbortSignal,
  ): Promise<string>;
}

/** Dependencies for the stateless protocol-generic OAuth2 provider. */
export interface OAuth2BrokerProviderOptions {
  readonly providerInstances: ProviderInstanceRegistry;
  readonly clientSecrets: OAuth2ClientSecretResolver;
  readonly clock?: BrokerClock;
  readonly httpClient?: OAuth2HttpClient;
  readonly scheduler?: TimeoutScheduler;
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function text(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
}

function jsonObject(bytes: Uint8Array): Readonly<Record<string, unknown>> {
  if (bytes.byteLength === 0 || bytes.byteLength > maximumTokenResponseBytes) {
    throw new OAuth2ProviderError(
      bytes.byteLength > maximumTokenResponseBytes
        ? 'upstream_response_too_large'
        : 'upstream_response_invalid',
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text(bytes));
  } catch (error) {
    if (error instanceof OAuth2ProviderError) {
      throw error;
    }
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  const parsed = record(value);
  if (parsed === undefined) {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  return parsed;
}

function boundedString(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximumFormValueLength
  ) {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  return value;
}

function expirationSeconds(value: unknown): number {
  const seconds = typeof value === 'string' && /^\d+$/u.test(value)
    ? Number(value)
    : value;
  if (
    typeof seconds !== 'number' ||
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > 2_147_483_647
  ) {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  return seconds;
}

function scopesFromToken(
  value: unknown,
  delimiter: ' ' | ',',
  fallback: readonly string[],
): readonly string[] {
  const parsed = value === undefined
    ? [...fallback]
    : typeof value === 'string'
      ? value.split(delimiter === ' ' ? /\s+/u : /,+/u)
      : Array.isArray(value)
        ? value.map(entry => boundedString(entry))
        : undefined;
  if (
    parsed === undefined ||
    parsed.length === 0 ||
    parsed.some(scope => scope.trim().length === 0) ||
    new Set(parsed).size !== parsed.length
  ) {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  return Object.freeze(parsed.map(scope => scope.trim()));
}

function retryAfter(
  headers: Readonly<Record<string, string>>,
  clock: BrokerClock,
): number | undefined {
  const raw = headers['retry-after'];
  if (raw === undefined) {
    return undefined;
  }
  if (/^\d+$/u.test(raw)) {
    const seconds = Number(raw);
    return Number.isSafeInteger(seconds) &&
      seconds >= 0 &&
      seconds <= maximumRetryAfterSeconds
      ? seconds
      : undefined;
  }
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) {
    return undefined;
  }
  const seconds = Math.ceil((timestamp - clock.now().getTime()) / 1000);
  return Number.isSafeInteger(seconds) &&
    seconds >= 0 &&
    seconds <= maximumRetryAfterSeconds
    ? seconds
    : undefined;
}

function appendBounded(
  params: URLSearchParams,
  key: string,
  value: string,
): void {
  if (
    value.length === 0 ||
    value.length > maximumFormValueLength
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  params.append(key, value);
}

function samePrincipal(
  left: Readonly<{ readonly kind: string; readonly entityRef?: string; readonly servicePrincipalId?: string }>,
  right: Readonly<{ readonly kind: string; readonly entityRef?: string; readonly servicePrincipalId?: string }>,
): boolean {
  return left.kind === right.kind &&
    (left.kind === 'user'
      ? left.entityRef === right.entityRef
      : left.servicePrincipalId === right.servicePrincipalId);
}

/** Stateless OAuth2/OIDC broker provider for all frozen declarative dialects. */
export class OAuth2BrokerProvider implements BrokerCredentialProvider {
  public readonly providerType = 'oauth2';
  public readonly managesUpstreamOperations = true;
  private readonly providerInstances: ProviderInstanceRegistry;
  private readonly clientSecrets: OAuth2ClientSecretResolver;
  private readonly clock: BrokerClock;
  private readonly httpClient: OAuth2HttpClient;
  private readonly scheduler?: TimeoutScheduler;

  public constructor(options: OAuth2BrokerProviderOptions) {
    this.providerInstances = options.providerInstances;
    this.clientSecrets = options.clientSecrets;
    this.clock = options.clock ?? { now: () => new Date() };
    this.scheduler = options.scheduler;
    this.httpClient = options.httpClient ?? new OAuth2NativeHttpClient({
      providerInstances: options.providerInstances,
    });
    for (const instance of options.providerInstances.oauth2Instances()) {
      const dialect = resolveOAuth2Dialect(instance);
      assertDialectConfiguration(instance, dialect);
      this.assertEndpointOrigins(instance);
    }
  }

  /** Exchanges one exact authorization code under one shared operation deadline. */
  public async exchangeCode(
    input: AuthorizationCodeExchangeRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrant> {
    const instance = this.resolveInstance(input.providerInstance);
    if (
      input.redirectUri !== instance.redirectUri ||
      instance.pkceMethod !== 'S256'
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    assertRequiredScopeCeiling(instance, input.requestedScopes);
    appendBounded(new URLSearchParams(), 'authorization_code', input.authorizationCode);
    if (
      input.codeVerifier !== undefined &&
      input.codeVerifier.length > maximumFormValueLength
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    return this.withDeadline(instance, signal, async deadline => {
      const secret = await this.resolveSecret(instance, deadline.operationSignal());
      const params = new URLSearchParams();
      const dialect = resolveOAuth2Dialect(instance);
      params.append('grant_type', 'authorization_code');
      appendBounded(params, 'code', input.authorizationCode);
      appendBounded(params, 'redirect_uri', instance.redirectUri);
      appendBounded(params, 'client_id', instance.clientId);
      this.appendScope(params, input.requestedScopes, dialect.scopeDelimiter);
      if (input.codeVerifier !== undefined) {
        appendBounded(params, 'code_verifier', input.codeVerifier);
      }
      this.authenticateForm(params, instance, dialect, secret);
      const response = await this.requestToken(
        instance,
        dialect,
        params,
        deadline,
        secret,
      );
      return this.grantFromResponse(
        response,
        instance,
        dialect,
        input.requestedScopes,
        input.expectedProviderAccountId,
        deadline,
      );
    });
  }

  /** Refreshes one grant and returns only the closed runtime result union. */
  public async refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult> {
    const instance = this.resolveInstance(input.providerInstance);
    assertRequiredScopeCeiling(instance, input.requiredScopes);
    try {
      return await this.withDeadline(instance, signal, async deadline => {
        const secret = await this.resolveSecret(
          instance,
          deadline.operationSignal(),
        );
        const dialect = resolveOAuth2Dialect(instance);
        const params = new URLSearchParams();
        params.append('grant_type', 'refresh_token');
        appendBounded(params, 'refresh_token', input.refreshToken);
        appendBounded(params, 'client_id', instance.clientId);
        this.appendScope(
          params,
          input.requiredScopes,
          dialect.scopeDelimiter,
        );
        this.authenticateForm(params, instance, dialect, secret);
        const response = await this.requestToken(
          instance,
          dialect,
          params,
          deadline,
          secret,
        );
        if (response.status === 401) {
          return { status: 'access_lost', cause: 'refresh_rejected' };
        }
        if (response.status === 403) {
          return {
            status: 'insufficient_permission',
            missingScopes: [...input.requiredScopes],
          };
        }
        if (response.status === 429 || response.status >= 500) {
          return {
            status: 'transient_failure',
            ...this.retryAfterResult(response),
          };
        }
        if (response.status < 200 || response.status >= 300) {
          const error = jsonObject(response.body)['error'];
          return error === 'invalid_grant'
            ? { status: 'access_lost', cause: 'refresh_rejected' }
            : { status: 'transient_failure' };
        }
        let grant: ProviderGrant;
        try {
          grant = await this.grantFromResponse(
            response,
            instance,
            dialect,
            input.requiredScopes,
            input.providerAccountId,
            deadline,
            input.refreshToken,
          );
        } catch (error) {
          if (
            error instanceof OAuth2ProviderError &&
            error.code === 'provider_account_mismatch'
          ) {
            return {
              status: 'access_lost',
              cause: 'provider_account_mismatch',
            };
          }
          throw error;
        }
        const missingScopes = input.requiredScopes.filter(
          scope => !grant.grantedScopes.includes(scope),
        );
        if (missingScopes.length > 0) {
          return {
            status: 'insufficient_permission',
            missingScopes: Object.freeze(missingScopes),
          };
        }
        return { status: 'rotated', grant };
      });
    } catch (error) {
      if (
        error instanceof OAuth2ProviderError &&
        error.code !== 'provider_configuration_error' &&
        error.code !== 'provider_account_mismatch' &&
        error.code !== 'insufficient_permission'
      ) {
        return {
          status: 'transient_failure',
          ...(error.retryAfterSeconds === undefined
            ? {}
            : { retryAfterSeconds: error.retryAfterSeconds }),
        };
      }
      throw error;
    }
  }

  /** Revokes one exact access token when a frozen revocation endpoint exists. */
  public async revokeGrant(
    input: RevokeGrantRequest,
    signal: AbortSignal,
  ): Promise<'revoked' | 'already_revoked' | 'unsupported'> {
    const instance = this.resolveInstance(input.providerInstance);
    if (instance.revocationUrl === undefined) {
      return 'unsupported';
    }
    const revocationUrl = instance.revocationUrl;
    return this.withDeadline(instance, signal, async deadline => {
      const dialect = resolveOAuth2Dialect(instance);
      const secret = dialect.revocationAuthMethod === 'none'
        ? undefined
        : await this.resolveSecret(instance, deadline.operationSignal());
      const params = new URLSearchParams();
      appendBounded(params, 'token', input.accessToken);
      appendBounded(params, 'client_id', instance.clientId);
      if (dialect.revocationAuthMethod === 'body') {
        appendBounded(params, 'client_secret', boundedString(secret));
      }
      const response = await this.httpClient.request({
        providerInstance: instance,
        url: revocationUrl,
        method: 'POST',
        headers: Object.freeze({
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: dialect.acceptJson ? 'application/json' : '*/*',
          ...(dialect.revocationAuthMethod === 'basic'
            ? { Authorization: this.basicAuthorization(instance, secret) }
            : {}),
        }),
        body: params.toString(),
        responseLimit: 'revocation',
        deadline,
      });
      if (response.status >= 200 && response.status < 300) {
        return 'revoked';
      }
      if (response.status === 400 && response.body.byteLength > 0) {
        const error = jsonObject(response.body)['error'];
        if (error === 'invalid_token') {
          return 'already_revoked';
        }
      }
      if (response.status === 429) {
        throw new OAuth2ProviderError(
          'upstream_request_failed',
          retryAfter(response.headers, this.clock),
        );
      }
      throw new OAuth2ProviderError('upstream_request_failed');
    });
  }

  /** Resolves one configured client-credentials service grant. */
  public async resolveServiceCredential(
    input: ServiceCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease> {
    const instance = this.resolveInstance(input.providerInstance);
    const service = instance.serviceCredential;
    if (service === undefined) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    assertRequiredScopeCeiling(instance, input.requiredScopes);
    assertProviderDispatch(instance, {
      destinationOrigin: input.destinationOrigin,
      requiredScopes: input.requiredScopes,
    });
    return this.withDeadline(instance, signal, async deadline => {
      const secret = await this.resolveSecret(
        instance,
        deadline.operationSignal(),
      );
      const dialect = resolveOAuth2Dialect(instance);
      const params = new URLSearchParams();
      params.append('grant_type', service.grantType);
      appendBounded(params, 'client_id', instance.clientId);
      this.appendScope(
        params,
        input.requiredScopes,
        dialect.scopeDelimiter,
      );
      this.authenticateForm(params, instance, dialect, secret);
      const response = await this.requestToken(
        instance,
        dialect,
        params,
        deadline,
        secret,
      );
      const grant = await this.grantFromResponse(
        response,
        instance,
        dialect,
        input.requiredScopes,
        service.providerAccountId,
        deadline,
      );
      const missingScopes = input.requiredScopes.filter(
        scope => !grant.grantedScopes.includes(scope),
      );
      if (missingScopes.length > 0) {
        throw new OAuth2ProviderError('insufficient_permission');
      }
      return Object.freeze({
        accessToken: grant.accessToken,
        tokenType: grant.tokenType,
        providerAccountId: grant.providerAccountId,
        issuedAt: grant.issuedAt,
        expiresAt: grant.expiresAt,
        grantedScopes: grant.grantedScopes,
      });
    });
  }

  /** Bridges only exact service intents to the service credential operation. */
  public async exchangeIntent(
    input: CredentialIntent,
    context: BrokerExchangeContext,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease> {
    if (
      standingKind(input.standing) !== 'service' ||
      input.tenantRef !== context.tenantRef ||
      !samePrincipal(input.principal, context.principal) ||
      input.destination.providerInstanceId !==
        context.providerInstance.providerInstanceId ||
      input.destination.origin !== context.destinationOrigin ||
      input.requiredPermissions.some(
        (scope, index) => scope !== context.requiredScopes[index],
      ) ||
      input.requiredPermissions.length !== context.requiredScopes.length
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    return this.resolveServiceCredential({
      tenantRef: input.tenantRef,
      principal: input.principal,
      providerInstance: context.providerInstance,
      destinationOrigin: context.destinationOrigin,
      requiredScopes: context.requiredScopes,
    }, signal);
  }

  private resolveInstance(
    supplied: AuthorizationCodeExchangeRequest['providerInstance'] |
      RefreshCredentialRequest['providerInstance'],
  ): ResolvedBrokerOAuth2ProviderInstanceConfig {
    const exact = this.providerInstances.resolveRequired(
      supplied.providerInstanceId,
    );
    if (
      exact.configKind !== 'broker-oauth2' ||
      exact !== supplied ||
      !Object.isFrozen(exact)
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    return exact;
  }

  private async withDeadline<T>(
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
    signal: AbortSignal,
    operation: (deadline: ProviderOperationDeadline) => Promise<T>,
  ): Promise<T> {
    const deadline = new ProviderOperationDeadline(
      instance,
      signal,
      this.scheduler,
    );
    try {
      return await operation(deadline);
    } catch (error) {
      if (error instanceof OAuth2ProviderError) {
        throw error;
      }
      throw new OAuth2ProviderError(
        signal.aborted || deadline.operationSignal().aborted
          ? 'upstream_timeout'
          : 'upstream_request_failed',
      );
    } finally {
      deadline.dispose();
    }
  }

  private async resolveSecret(
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
    signal: AbortSignal,
  ): Promise<string> {
    const secret = await this.clientSecrets.resolve({
      providerInstanceId: instance.providerInstanceId,
      clientSecretRef: instance.clientSecretRef,
    }, signal);
    return boundedString(secret);
  }

  private appendScope(
    params: URLSearchParams,
    scopes: readonly string[],
    delimiter: ' ' | ',',
  ): void {
    if (scopes.length > 0) {
      appendBounded(params, 'scope', scopes.join(delimiter));
    }
  }

  private authenticateForm(
    params: URLSearchParams,
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
    dialect: OAuth2Dialect,
    secret: string,
  ): void {
    if (dialect.tokenAuthMethod === 'body') {
      appendBounded(params, 'client_secret', secret);
    } else {
      void instance;
    }
  }

  private basicAuthorization(
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
    secret: string | undefined,
  ): string {
    if (secret === undefined) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    return `Basic ${Buffer.from(
      `${instance.clientId}:${secret}`,
      'utf8',
    ).toString('base64')}`;
  }

  private requestToken(
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
    dialect: OAuth2Dialect,
    params: URLSearchParams,
    deadline: ProviderOperationDeadline,
    secret: string,
  ): Promise<OAuth2HttpResult> {
    return this.httpClient.request({
      providerInstance: instance,
      url: instance.tokenUrl,
      method: 'POST',
      headers: Object.freeze({
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: dialect.acceptJson ? 'application/json' : '*/*',
        ...(dialect.tokenAuthMethod === 'basic'
          ? { Authorization: this.basicAuthorization(instance, secret) }
          : {}),
      }),
      body: params.toString(),
      responseLimit: 'token',
      deadline,
    });
  }

  private async grantFromResponse(
    response: OAuth2HttpResult,
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
    dialect: OAuth2Dialect,
    requestedScopes: readonly string[],
    expectedProviderAccountId: string | undefined,
    deadline: ProviderOperationDeadline,
    previousRefreshToken?: string,
  ): Promise<ProviderGrant> {
    if (response.status < 200 || response.status >= 300) {
      throw new OAuth2ProviderError(
        'upstream_request_failed',
        response.status === 429
          ? retryAfter(response.headers, this.clock)
          : undefined,
      );
    }
    const payload = jsonObject(response.body);
    const accessToken = boundedString(extractBoundedPath(
      payload,
      dialect.tokenPaths.accessToken,
    ));
    const refreshValue = extractBoundedPath(
      payload,
      dialect.tokenPaths.refreshToken,
    );
    const refreshToken = refreshValue === undefined
      ? dialect.refreshTokenRotation === 'required' ||
          previousRefreshToken === undefined
        ? undefined
        : previousRefreshToken
      : boundedString(refreshValue);
    if (
      dialect.refreshTokenRotation === 'required' &&
      refreshToken === undefined
    ) {
      throw new OAuth2ProviderError('upstream_response_invalid');
    }
    const issuedAt = this.clock.now();
    const expiresAt = new Date(
      issuedAt.getTime() +
      expirationSeconds(extractBoundedPath(
        payload,
        dialect.tokenPaths.expiresIn,
      )) * 1000,
    );
    const grantedScopes = scopesFromToken(
      extractBoundedPath(payload, dialect.tokenPaths.scope),
      dialect.scopeDelimiter,
      requestedScopes,
    );
    assertRequiredScopeCeiling(instance, grantedScopes);
    const providerAccountId = await discoverProviderAccount({
      config: instance,
      dialect,
      tokenPayload: payload,
      accessToken,
      expectedProviderAccountId,
      httpClient: this.httpClient,
      deadline,
      clock: this.clock,
    });
    return Object.freeze({
      accessToken,
      ...(refreshToken === undefined ? {} : { refreshToken }),
      tokenType: boundedString(payload['token_type'] ?? 'Bearer'),
      providerAccountId,
      issuedAt: new Date(issuedAt.getTime()),
      expiresAt,
      grantedScopes,
    });
  }

  private assertEndpointOrigins(
    instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
  ): void {
    const urls = [
      instance.tokenUrl,
      instance.revocationUrl,
      instance.jwksUrl,
      instance.accountDiscovery?.mode === 'oidc-userinfo' ||
        instance.accountDiscovery?.mode === 'json-endpoint'
        ? instance.accountDiscovery.url
        : undefined,
    ];
    if (urls.some(url =>
      url !== undefined &&
      !instance.allowedApiOrigins.includes(new URL(url).origin))) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
  }

  private retryAfterResult(
    response: OAuth2HttpResult,
  ): { readonly retryAfterSeconds?: number } {
    const seconds = retryAfter(response.headers, this.clock);
    return seconds === undefined ? {} : { retryAfterSeconds: seconds };
  }
}
