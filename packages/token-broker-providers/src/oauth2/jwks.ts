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
import { createPublicKey, verify } from 'node:crypto';
import type {
  BrokerClock,
  ProviderOperationDeadline,
  ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import { OAuth2ProviderError } from './errors.js';
import type {
  OAuth2HttpClient,
  OAuth2HttpResult,
} from './http-client.js';

const maximumCompactJwtBytes = 16_384;
const maximumJwksBytes = 262_144;
const allowedAlgorithms = new Set(['RS256', 'ES256']);

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function base64UrlBytes(segment: string): Uint8Array {
  if (
    segment.length === 0 ||
    !/^[A-Za-z0-9_-]+$/u.test(segment) ||
    segment.length > maximumCompactJwtBytes * 2
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  try {
    return Buffer.from(segment, 'base64url');
  } catch {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
}

function parseJsonObject(
  bytes: Uint8Array,
  maximumBytes = maximumCompactJwtBytes,
): Readonly<Record<string, unknown>> {
  if (bytes.byteLength === 0 || bytes.byteLength > maximumBytes) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const parsed = record(value);
  if (parsed === undefined) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  return parsed;
}

function parseJwtHeader(
  value: Readonly<Record<string, unknown>>,
): { readonly algorithm: string; readonly kid: string } {
  const algorithm = value['alg'];
  const kid = value['kid'];
  const type = value['typ'];
  if (
    typeof algorithm !== 'string' ||
    !allowedAlgorithms.has(algorithm) ||
    typeof kid !== 'string' ||
    kid.trim().length === 0 ||
    Buffer.byteLength(kid, 'utf8') > 512 ||
    (type !== undefined && type !== 'JWT') ||
    Object.keys(value).some(key => key !== 'alg' && key !== 'kid' && key !== 'typ')
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  return Object.freeze({ algorithm, kid });
}

function parseJwks(
  result: OAuth2HttpResult,
): readonly Readonly<Record<string, unknown>>[] {
  if (result.status < 200 || result.status >= 300) {
    throw new OAuth2ProviderError('upstream_request_failed');
  }
  const root = parseJsonObject(result.body, maximumJwksBytes);
  const keys = root['keys'];
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 32) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const records: Readonly<Record<string, unknown>>[] = [];
  for (const key of keys) {
    const parsed = record(key);
    if (parsed === undefined) {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
    records.push(parsed);
  }
  return Object.freeze(records);
}

function nonEmptyKeyValue(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 4_096 ||
    !/^[A-Za-z0-9_-]+$/u.test(value)
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  return value;
}

function verificationKey(
  jwk: Readonly<Record<string, unknown>>,
  algorithm: string,
) {
  const declaredAlgorithm = jwk['alg'];
  const kty = jwk['kty'];
  if (
    declaredAlgorithm !== undefined &&
    declaredAlgorithm !== algorithm
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  if (algorithm === 'RS256' && kty === 'RSA') {
    try {
      return createPublicKey({
        key: {
          kty: 'RSA',
          n: nonEmptyKeyValue(jwk['n']),
          e: nonEmptyKeyValue(jwk['e']),
          alg: 'RS256',
        },
        format: 'jwk',
      });
    } catch {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
  }
  if (algorithm === 'ES256' && kty === 'EC') {
    if (jwk['crv'] !== 'P-256') {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
    try {
      return createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: nonEmptyKeyValue(jwk['x']),
          y: nonEmptyKeyValue(jwk['y']),
          alg: 'ES256',
        },
        format: 'jwk',
      });
    } catch {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
  }
  throw new OAuth2ProviderError('provider_identification_failed');
}

function encodeDerLength(length: number): Uint8Array {
  if (length < 128) {
    return new Uint8Array([length]);
  }
  return new Uint8Array([0x81, length]);
}

function derInteger(value: Uint8Array): Uint8Array {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) {
    start += 1;
  }
  const unsigned = value.subarray(start);
  const needsPrefix = (unsigned[0] ?? 0) >= 128;
  const contentLength = unsigned.byteLength + (needsPrefix ? 1 : 0);
  const length = encodeDerLength(contentLength);
  const result = new Uint8Array(1 + length.length + contentLength);
  let offset = 0;
  result[offset++] = 0x02;
  result.set(length, offset);
  offset += length.length;
  if (needsPrefix) {
    result[offset++] = 0;
  }
  result.set(unsigned, offset);
  return result;
}

function verifySignature(
  algorithm: string,
  signingInput: string,
  signature: Uint8Array,
  key: ReturnType<typeof createPublicKey>,
): void {
  let candidate = signature;
  if (algorithm === 'ES256') {
    if (signature.byteLength !== 64) {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
    const r = derInteger(signature.subarray(0, 32));
    const s = derInteger(signature.subarray(32));
    const contentLength = r.byteLength + s.byteLength;
    const length = encodeDerLength(contentLength);
    const encoded = new Uint8Array(1 + length.length + contentLength);
    let offset = 0;
    encoded[offset++] = 0x30;
    encoded.set(length, offset);
    offset += length.length;
    encoded.set(r, offset);
    offset += r.byteLength;
    encoded.set(s, offset);
    candidate = encoded;
  }
  let valid = false;
  try {
    valid = verify('SHA256', Buffer.from(signingInput), key, candidate);
  } catch {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  if (!valid) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
}

function validateClaims(
  claims: Readonly<Record<string, unknown>>,
  config: ResolvedBrokerOAuth2ProviderInstanceConfig,
  clock: BrokerClock,
): void {
  const audience = claims['aud'];
  const audienceValid = audience === config.clientId ||
    Array.isArray(audience) &&
      audience.length === 1 &&
      audience[0] === config.clientId;
  const subject = claims['sub'];
  const expiration = claims['exp'];
  if (
    claims['iss'] !== config.issuer ||
    !audienceValid ||
    !Number.isSafeInteger(expiration) ||
    typeof expiration !== 'number' ||
    expiration * 1000 <= clock.now().getTime() ||
    typeof subject !== 'string' ||
    subject.trim().length === 0 ||
    Buffer.byteLength(subject, 'utf8') > 512
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
}

/** Verifies one compact OIDC token through the exact frozen JWKS endpoint. */
export async function verifyOidcIdToken(input: {
  readonly token: string;
  readonly config: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly httpClient: OAuth2HttpClient;
  readonly deadline: ProviderOperationDeadline;
  readonly clock: BrokerClock;
}): Promise<Readonly<Record<string, unknown>>> {
  if (
    Buffer.byteLength(input.token, 'utf8') > maximumCompactJwtBytes ||
    input.config.jwksUrl === undefined
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const segments = input.token.split('.');
  if (segments.length !== 3) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const encodedHeader = segments[0];
  const encodedClaims = segments[1];
  const encodedSignature = segments[2];
  if (
    encodedHeader === undefined ||
    encodedClaims === undefined ||
    encodedSignature === undefined
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const header = parseJwtHeader(parseJsonObject(base64UrlBytes(encodedHeader)));
  const signature = base64UrlBytes(encodedSignature);
  const jwks = parseJwks(await input.httpClient.request({
    providerInstance: input.config,
    url: input.config.jwksUrl,
    method: 'GET',
    headers: Object.freeze({ Accept: 'application/json' }),
    responseLimit: 'jwks',
    deadline: input.deadline,
  }));
  const matching = jwks.filter(jwk => jwk['kid'] === header.kid);
  if (matching.length !== 1) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const exact = matching[0];
  if (exact === undefined) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  const publicKey = verificationKey(exact, header.algorithm);
  verifySignature(
    header.algorithm,
    `${encodedHeader}.${encodedClaims}`,
    signature,
    publicKey,
  );
  const claimsBytes = base64UrlBytes(encodedClaims);
  const claims = parseJsonObject(claimsBytes);
  validateClaims(claims, input.config, input.clock);
  return claims;
}
