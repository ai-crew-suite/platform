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
import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { request as requestHttp } from 'node:http';
import { isIP } from 'node:net';

/** Frozen network ceiling for one operator-pinned HTTPS endpoint. */
export interface HardenedHttpsOptions {
  readonly pinnedKmsEndpoint: string;
  readonly allowLoopbackDevelopment?: boolean;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly allowedPathPrefixes: readonly string[];
}

function invalid(): never {
  throw new TypeError('TOKEN_BROKER_KMS_ENDPOINT_INVALID');
}

function endpointError(): TypeError {
  return new TypeError('TOKEN_BROKER_KMS_ENDPOINT_INVALID');
}

function canonicalOrigin(
  endpoint: string,
  allowLoopbackDevelopment: boolean,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    invalid();
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    (parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' &&
        allowLoopbackDevelopment &&
        (parsed.hostname.startsWith('127.') ||
          parsed.hostname === '::1' ||
          parsed.hostname === '[::1]')))
  ) {
    invalid();
  }
  return parsed;
}

function isPrivateIpv4(address: string): boolean {
  const octets = address.split('.');
  if (octets.length !== 4) return true;
  const first = Number(octets[0]);
  const second = Number(octets[1]);
  return first === 10 ||
    first === 127 ||
    first === 0 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127) ||
    first >= 224;
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  return normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    /^fe[89ab]/u.test(normalized) ||
    normalized.startsWith('ff') ||
    normalized.startsWith('::ffff:127.') ||
    normalized.startsWith('::ffff:10.') ||
    normalized.startsWith('::ffff:192.168.') ||
    normalized.startsWith('::ffff:169.254.');
}

function addressIsAllowed(
  address: string,
  allowLoopbackDevelopment: boolean,
): boolean {
  const family = isIP(address);
  if (family === 4) {
    return allowLoopbackDevelopment
      ? address.startsWith('127.')
      : !isPrivateIpv4(address);
  }
  if (family === 6) {
    return allowLoopbackDevelopment
      ? address === '::1'
      : !isPrivateIpv6(address);
  }
  return false;
}

function validateOptions(options: HardenedHttpsOptions): URL {
  const pinned = canonicalOrigin(
    options.pinnedKmsEndpoint,
    options.allowLoopbackDevelopment === true,
  );
  if (
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs < 1 ||
    options.timeoutMs > 60_000 ||
    !Number.isSafeInteger(options.maxResponseBytes) ||
    options.maxResponseBytes < 1 ||
    options.maxResponseBytes > 1_048_576 ||
    options.allowedPathPrefixes.length === 0 ||
    options.allowedPathPrefixes.some(prefix =>
      !prefix.startsWith('/') || prefix.includes('..'))
  ) {
    invalid();
  }
  return pinned;
}

async function resolvePinnedAddress(
  url: URL,
  allowLoopbackDevelopment: boolean,
): Promise<{ readonly address: string; readonly family: 4 | 6 }> {
  const literalFamily = isIP(url.hostname);
  if (literalFamily !== 0) {
    if (!addressIsAllowed(url.hostname, allowLoopbackDevelopment)) invalid();
    return literalFamily === 4
      ? { address: url.hostname, family: 4 }
      : { address: url.hostname, family: 6 };
  }
  const resolutions = await lookup(url.hostname, { all: true });
  if (
    resolutions.length === 0 ||
    resolutions.some(resolution =>
      !addressIsAllowed(resolution.address, allowLoopbackDevelopment))
  ) {
    invalid();
  }
  const selected = resolutions[0];
  if (selected === undefined) invalid();
  return {
    address: selected.address,
    family: selected.family === 4 ? 4 : 6,
  };
}

/** Sends one redirect-free, DNS-pinned, response-bounded JSON HTTPS request. */
export async function requestHardenedJson(options: {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly ceiling: HardenedHttpsOptions;
  readonly signal?: AbortSignal;
}): Promise<unknown> {
  const pinned = validateOptions(options.ceiling);
  const target = canonicalOrigin(
    options.url,
    options.ceiling.allowLoopbackDevelopment === true,
  );
  if (
    target.origin !== pinned.origin ||
    target.origin !== new URL(options.ceiling.pinnedKmsEndpoint).origin ||
    !options.ceiling.allowedPathPrefixes.some(prefix =>
      target.pathname.startsWith(prefix))
  ) {
    invalid();
  }
  if (options.signal?.aborted) {
    throw new DOMException('KMS request aborted', 'AbortError');
  }
  const resolved = await resolvePinnedAddress(
    target,
    options.ceiling.allowLoopbackDevelopment === true,
  );
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const requestOptions = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: options.method,
      headers: options.headers,
      lookup: (
        _hostname: string,
        _options: unknown,
        callback: (
          error: NodeJS.ErrnoException | null,
          address: string | LookupAddress[],
          family?: number,
        ) => void,
      ) => {
        callback(null, resolved.address, resolved.family);
      },
    };
    const send = target.protocol === 'http:' ? requestHttp : request;
    const outbound = send(requestOptions, response => {
      if (
        response.statusCode !== undefined &&
        response.statusCode >= 300 &&
        response.statusCode < 400
      ) {
        outbound.destroy();
        reject(endpointError());
        return;
      }
      const chunks: Buffer[] = [];
      let byteLength = 0;
      response.on('data', chunk => {
        if (typeof chunk === 'string') {
          chunk = Buffer.from(chunk);
        }
        if (!(chunk instanceof Uint8Array)) {
          outbound.destroy();
          reject(endpointError());
          return;
        }
        byteLength += chunk.byteLength;
        if (byteLength > options.ceiling.maxResponseBytes) {
          outbound.destroy();
          reject(endpointError());
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      response.on('end', () => {
        if (
          response.statusCode === undefined ||
          response.statusCode < 200 ||
          response.statusCode >= 300
        ) {
          reject(endpointError());
          return;
        }
        resolve(Buffer.concat(chunks, byteLength));
      });
      response.on('error', reject);
    });
    const onAbort = () => outbound.destroy(
      new DOMException('KMS request aborted', 'AbortError'),
    );
    options.signal?.addEventListener('abort', onAbort, { once: true });
    outbound.once('close', () => {
      options.signal?.removeEventListener('abort', onAbort);
    });
    outbound.setTimeout(options.ceiling.timeoutMs, () => {
      outbound.destroy(new DOMException('KMS request timed out', 'TimeoutError'));
    });
    outbound.on('error', reject);
    if (options.body !== undefined) outbound.write(options.body);
    outbound.end();
  });
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    invalid();
  } finally {
    bytes.fill(0);
  }
}
