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
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
const allowedOrigins = new Set(
  (process.env.WB36_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)
    .map(origin => {
      const parsed = new URL(origin);
      if (
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== '/' ||
        parsed.search ||
        parsed.hash
      ) {
        throw new TypeError(`Invalid WB36 egress origin: ${origin}`);
      }
      return `${parsed.protocol}//${parsed.host}`;
    }),
);
for (const name of ['WB36_POSTGRES_URL', 'WB36_TEMPORAL_ADDRESS']) {
  const value = process.env[name];
  if (!value) continue;
  const endpoint = name === 'WB36_POSTGRES_URL'
    ? new URL(value)
    : new URL(`tcp://${value}`);
  const protocol = name === 'WB36_POSTGRES_URL' ? 'https:' : 'http:';
  const host = endpoint.hostname.toLowerCase();
  if (localHosts.has(host)) continue;
  const defaultPort = name === 'WB36_POSTGRES_URL' ? '5432' : '7233';
  allowedOrigins.add(`${protocol}//${host}:${endpoint.port || defaultPort}`);
}

function assertAllowedHost(host, port, protocol, transportAgnostic = false) {
  const normalizedHost = String(host ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  if (localHosts.has(normalizedHost)) return;
  const normalizedProtocol = protocol === 'tls:' ? 'https:' : protocol;
  const origin = `${normalizedProtocol}//${normalizedHost}:${port}`;
  const alternateOrigin = `${normalizedProtocol === 'https:' ? 'http:' : 'https:'}//${normalizedHost}:${port}`;
  if (!allowedOrigins.has(origin) &&
      !(transportAgnostic && allowedOrigins.has(alternateOrigin))) {
    throw new Error(`WB36_EGRESS_BLOCKED: ${origin}`);
  }
}

function requestHost(options, protocol) {
  if (typeof options === 'string') {
    const url = new URL(options);
    assertAllowedHost(
      url.hostname,
      url.port || (url.protocol === 'https:' ? '443' : '80'),
      url.protocol,
    );
    return;
  }
  if (options instanceof URL) {
    assertAllowedHost(
      options.hostname,
      options.port || (protocol === 'https:' ? '443' : '80'),
      protocol,
    );
    return;
  }
  const host = options?.hostname ?? options?.host ?? 'localhost';
  const port = options?.port ?? (protocol === 'https:' ? 443 : 80);
  assertAllowedHost(host, port, protocol);
}

const originalHttpRequest = http.request;
http.request = function guardedHttpRequest(...args) {
  requestHost(args[0], 'http:');
  return originalHttpRequest.apply(this, args);
};

const originalHttpsRequest = https.request;
https.request = function guardedHttpsRequest(...args) {
  requestHost(args[0], 'https:');
  return originalHttpsRequest.apply(this, args);
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async function guardedFetch(input, init) {
  const target = input instanceof Request ? input.url : String(input);
  const url = new URL(target);
  assertAllowedHost(
    url.hostname,
    url.port || (url.protocol === 'https:' ? '443' : '80'),
    url.protocol,
  );
  return await originalFetch(input, init);
};

const originalSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedSocketConnect(...args) {
  const options = typeof args[0] === 'object'
    ? args[0]
    : typeof args[1] === 'object'
      ? args[1]
      : undefined;
  if (options && !options.path) {
    assertAllowedHost(
      options.host ?? options.hostname ?? 'localhost',
      options.port,
      'http:',
      true,
    );
  } else if (typeof args[0] === 'number') {
    assertAllowedHost(args[1], args[0], 'http:', true);
  }
  return originalSocketConnect.apply(this, args);
};

const originalTlsConnect = tls.connect;
tls.connect = function guardedTlsConnect(...args) {
  const options = typeof args[0] === 'object'
    ? args[0]
    : typeof args[1] === 'object'
      ? args[1]
      : undefined;
  if (options && !options.socket && !options.path) {
    assertAllowedHost(options.host ?? options.hostname, options.port ?? 443, 'https:', true);
  }
  return originalTlsConnect.apply(this, args);
};
