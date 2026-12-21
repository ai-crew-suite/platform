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
import type { LookupAddress, LookupAllOptions, LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import type { IncomingHttpHeaders, RequestOptions } from 'node:http';
import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { isIP } from 'node:net';
import type {
  ProviderInstanceRegistry,
  ProviderOperationDeadline,
  ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import { readBoundedBody } from './bounded-reader.js';
import { OAuth2ProviderError } from './errors.js';

type DnsResolver = (
  hostname: string,
  options: LookupAllOptions,
) => Promise<readonly LookupAddress[]>;

type NativeLookup = (
  hostname: string,
  options: LookupOptions,
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
) => void;

/** One request through the provider-owned hardened transport. */
export interface OAuth2HttpRequest {
  readonly providerInstance: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly url: string;
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly responseLimit:
    | 'token'
    | 'revocation'
    | 'account-discovery'
    | 'jwks';
  readonly deadline: ProviderOperationDeadline;
}

/** Bounded transport result consumed only inside the provider package. */
export interface OAuth2HttpResult {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** Minimal injection seam for deterministic OAuth2 provider conformance tests. */
export interface OAuth2HttpClient {
  request(input: OAuth2HttpRequest): Promise<OAuth2HttpResult>;
}

export interface OAuth2NativeHttpClientOptions {
  readonly providerInstances: ProviderInstanceRegistry;
  readonly resolveDns?: DnsResolver;
}

const limits = Object.freeze({
  token: 65_536,
  revocation: 65_536,
  'account-discovery': 262_144,
  jwks: 262_144,
});

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

function privateIpv4(address: string): boolean {
  const octets = address.split('.');
  if (octets.length !== 4) {
    return true;
  }
  const numbers = octets.map(Number);
  if (numbers.some(number =>
    !Number.isSafeInteger(number) || number < 0 || number > 255)) {
    return true;
  }
  const first = numbers[0] ?? 0;
  const second = numbers[1] ?? 0;
  return first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224;
}

function mappedIpv4(address: string): string | undefined {
  const dotted = address.match(/^(?:0*:)*ffff:(\d+\.\d+\.\d+\.\d+)$/iu);
  if (dotted?.[1]) {
    return dotted[1];
  }
  const hex = address.match(/^(?:0*:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu);
  if (!hex?.[1] || !hex[2]) {
    return undefined;
  }
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return [
    (high >> 8) & 255,
    high & 255,
    (low >> 8) & 255,
    low & 255,
  ].join('.');
}

function privateAddress(address: string): boolean {
  const normalized = stripIpv6Brackets(address).toLowerCase();
  const family = isIP(normalized);
  if (family === 4) {
    return privateIpv4(normalized);
  }
  if (family !== 6) {
    return true;
  }
  const mapped = mappedIpv4(normalized);
  if (mapped !== undefined) {
    return privateIpv4(mapped);
  }
  return normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    /^fe[89ab]/u.test(normalized) ||
    normalized.startsWith('ff');
}

function requestUrl(
  config: ResolvedBrokerOAuth2ProviderInstanceConfig,
  input: OAuth2HttpRequest,
): URL {
  const configured = input.responseLimit === 'token'
    ? config.tokenUrl
    : input.responseLimit === 'revocation'
      ? config.revocationUrl
      : input.responseLimit === 'jwks'
        ? config.jwksUrl
        : config.accountDiscovery?.mode === 'oidc-userinfo' ||
            config.accountDiscovery?.mode === 'json-endpoint'
          ? config.accountDiscovery.url
          : undefined;
  if (configured === undefined || configured !== input.url) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  let target: URL;
  try {
    target = new URL(input.url);
  } catch {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  if (
    target.username !== '' ||
    target.password !== '' ||
    target.hash !== '' ||
    !config.allowedApiOrigins.includes(target.origin)
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  const hostname = stripIpv6Brackets(target.hostname);
  if (target.protocol === 'http:') {
    if (
      config.allowPrivateEndpoints !== true ||
      !hostname.startsWith('127.') &&
      hostname !== '::1' &&
      hostname !== 'localhost'
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
  } else if (target.protocol !== 'https:') {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  if (
    isIP(hostname) !== 0 &&
    privateAddress(hostname) &&
    config.allowPrivateEndpoints !== true
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  return target;
}

function normalizedHeaders(
  headers: IncomingHttpHeaders,
): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string') {
      entries.push([name.toLowerCase(), value]);
    } else if (Array.isArray(value)) {
      entries.push([name.toLowerCase(), value.join(', ')]);
    }
  }
  return Object.freeze(Object.fromEntries(entries));
}

function parseContentLength(
  headers: IncomingHttpHeaders,
  limit: number,
): void {
  const raw = headers['content-length'];
  if (raw === undefined) {
    return;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (
    value === undefined ||
    !/^\d+$/u.test(value) ||
    Number(value) > limit
  ) {
    throw new OAuth2ProviderError('upstream_response_too_large');
  }
}

function concurrencyError(error: unknown): boolean {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'UPSTREAM_CONCURRENCY_LIMITED';
}

/** Native redirect-free and DNS-pinned OAuth2 HTTP client. */
export class OAuth2NativeHttpClient implements OAuth2HttpClient {
  private readonly resolveDns: DnsResolver;

  public constructor(
    private readonly options: OAuth2NativeHttpClientOptions,
  ) {
    this.resolveDns = options.resolveDns ?? (async (hostname, dnsOptions) =>
      lookup(hostname, dnsOptions));
  }

  /** Sends one exact configured endpoint request under the registry permit. */
  public async request(input: OAuth2HttpRequest): Promise<OAuth2HttpResult> {
    const registryConfig = this.options.providerInstances.resolveRequired(
      input.providerInstance.providerInstanceId,
    );
    if (
      registryConfig.configKind !== 'broker-oauth2' ||
      registryConfig !== input.providerInstance
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    const target = requestUrl(registryConfig, input);
    const addresses = await this.resolveAddresses(target, registryConfig);
    const selected = addresses[0];
    if (selected === undefined) {
      throw new OAuth2ProviderError('upstream_request_failed');
    }
    try {
      return await this.options.providerInstances.runUpstream(
        registryConfig.providerInstanceId,
        async () => this.send(
          input,
          target,
          addresses,
          selected,
        ),
      );
    } catch (error) {
      if (concurrencyError(error)) {
        throw new OAuth2ProviderError('UPSTREAM_CONCURRENCY_LIMITED', 1);
      }
      if (error instanceof OAuth2ProviderError) {
        throw error;
      }
      throw new OAuth2ProviderError('upstream_request_failed');
    }
  }

  private async resolveAddresses(
    target: URL,
    config: ResolvedBrokerOAuth2ProviderInstanceConfig,
  ): Promise<readonly LookupAddress[]> {
    const hostname = stripIpv6Brackets(target.hostname);
    const literalFamily = isIP(hostname);
    if (literalFamily !== 0) {
      if (
        privateAddress(hostname) &&
        config.allowPrivateEndpoints !== true
      ) {
        throw new OAuth2ProviderError('provider_configuration_error');
      }
      return Object.freeze([{
        address: hostname,
        family: literalFamily,
      }]);
    }
    let addresses: readonly LookupAddress[];
    try {
      addresses = await this.resolveDns(hostname, {
        all: true,
        verbatim: true,
      });
    } catch {
      throw new OAuth2ProviderError('upstream_request_failed');
    }
    if (
      addresses.length === 0 ||
      addresses.some(address =>
        privateAddress(address.address) &&
        config.allowPrivateEndpoints !== true)
    ) {
      throw new OAuth2ProviderError('provider_configuration_error');
    }
    return Object.freeze(addresses.map(address => Object.freeze({
      address: address.address,
      family: address.family,
    })));
  }

  private async send(
    input: OAuth2HttpRequest,
    target: URL,
    addresses: readonly LookupAddress[],
    selected: LookupAddress,
  ): Promise<OAuth2HttpResult> {
    const requestSignal = input.deadline.requestSignal();
    const limit = limits[input.responseLimit];
    try {
      const lookupPinned: NativeLookup = (hostname, options, callback) => {
        if (hostname !== stripIpv6Brackets(target.hostname)) {
          callback(new Error('DNS_PIN_MISMATCH'), '');
          return;
        }
        if (options.all === true) {
          callback(null, [...addresses]);
          return;
        }
        callback(null, selected.address, selected.family);
      };
      const requestOptions: RequestOptions = {
        protocol: target.protocol,
        hostname: stripIpv6Brackets(target.hostname),
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: input.method,
        headers: input.headers,
        lookup: lookupPinned,
        signal: requestSignal.signal,
      };
      const send = target.protocol === 'http:' ? requestHttp : requestHttps;
      return await new Promise<OAuth2HttpResult>((resolve, reject) => {
        const outbound = send(requestOptions, response => {
          const status = response.statusCode;
          if (
            status !== undefined &&
            status >= 300 &&
            status < 400
          ) {
            response.destroy();
            reject(new OAuth2ProviderError('upstream_redirect_rejected'));
            return;
          }
          try {
            parseContentLength(response.headers, limit);
          } catch (error) {
            response.destroy();
            reject(error);
            return;
          }
          void readBoundedBody(
            response,
            limit,
            requestSignal.signal,
          ).then(body => {
            if (status === undefined) {
              reject(new OAuth2ProviderError('upstream_response_invalid'));
              return;
            }
            resolve(Object.freeze({
              status,
              headers: normalizedHeaders(response.headers),
              body,
            }));
          }).catch(reject);
        });
        outbound.on('error', error => {
          if (requestSignal.signal.aborted) {
            reject(new OAuth2ProviderError('upstream_timeout'));
            return;
          }
          reject(error);
        });
        if (input.body !== undefined) {
          outbound.write(input.body);
        }
        outbound.end();
      });
    } catch (error) {
      if (error instanceof OAuth2ProviderError) {
        throw error;
      }
      if (requestSignal.signal.aborted) {
        throw new OAuth2ProviderError('upstream_timeout');
      }
      throw new OAuth2ProviderError('upstream_request_failed');
    } finally {
      requestSignal.dispose();
    }
  }
}
