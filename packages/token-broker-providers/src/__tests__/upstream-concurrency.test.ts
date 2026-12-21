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
import { createServer, type Server } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  ProviderInstanceRegistry,
  type ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import { OAuth2NativeHttpClient } from '../oauth2/http-client.js';
import { OAuth2BrokerProvider } from '../oauth2/provider.js';
import { oauth2Config, providerClock } from './oauth2-test-helpers.js';

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('expected TCP address');
  }
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

function exchange(
  provider: OAuth2BrokerProvider,
  instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
): ReturnType<OAuth2BrokerProvider['exchangeCode']> {
  return provider.exchangeCode({
    tenantRef: createTenantRef('tenant-a'),
    principal: { kind: 'user', entityRef: 'user:alice' },
    providerInstance: instance,
    authorizationCode: 'code',
    redirectUri: instance.redirectUri,
    requestedScopes: ['read'],
    expectedProviderAccountId: 'account-1',
  }, new AbortController().signal);
}

describe('OAuth2 upstream concurrency', () => {
  it('fails immediately at saturation and releases the permit after completion', async () => {
    let releaseFirst: () => void = () => undefined;
    let markStarted: () => void = () => undefined;
    const blocked = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const started = new Promise<void>(resolve => {
      markStarted = resolve;
    });
    let requests = 0;
    const server = createServer(async (_request, response) => {
      requests += 1;
      if (requests === 1) {
        markStarted();
        await blocked;
      }
      response.statusCode = 200;
      response.end(JSON.stringify({
        access_token: 'access',
        expires_in: 60,
        scope: 'read',
      }));
    });
    const port = await listen(server);
    const source = oauth2Config();
    const origin = `http://127.0.0.1:${port}`;
    Reflect.set(source, 'allowPrivateEndpoints', true);
    Reflect.set(source, 'allowedApiOrigins', [origin]);
    Reflect.set(source, 'tokenUrl', `${origin}/token`);
    Reflect.set(source, 'revocationUrl', `${origin}/revoke`);
    Reflect.set(source, 'jwksUrl', undefined);
    Reflect.set(source, 'accountDiscovery', { mode: 'none' });
    Reflect.set(source, 'maxConcurrentUpstreamRequests', 1);
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    const provider = new OAuth2BrokerProvider({
      providerInstances: registry,
      clientSecrets: {
        resolve: async () => 'secret',
      },
      clock: providerClock(),
      httpClient: new OAuth2NativeHttpClient({
        providerInstances: registry,
      }),
    });
    try {
      const first = exchange(provider, instance);
      await started;
      await expect(exchange(provider, instance)).rejects.toMatchObject({
        code: 'UPSTREAM_CONCURRENCY_LIMITED',
        retryAfterSeconds: 1,
      });
      releaseFirst();
      await expect(first).resolves.toMatchObject({
        providerAccountId: 'account-1',
      });
      await expect(exchange(provider, instance)).resolves.toMatchObject({
        providerAccountId: 'account-1',
      });
    } finally {
      releaseFirst();
      await close(server);
    }
  });

  it('releases the instance permit after an oversized response', async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      if (requests === 1) {
        response.statusCode = 200;
        response.end(new Uint8Array(65_537));
        return;
      }
      response.statusCode = 200;
      response.end(JSON.stringify({
        access_token: 'access',
        expires_in: 60,
        scope: 'read',
      }));
    });
    const port = await listen(server);
    const source = oauth2Config();
    const origin = `http://127.0.0.1:${port}`;
    Reflect.set(source, 'allowPrivateEndpoints', true);
    Reflect.set(source, 'allowedApiOrigins', [origin]);
    Reflect.set(source, 'tokenUrl', `${origin}/token`);
    Reflect.set(source, 'revocationUrl', undefined);
    Reflect.set(source, 'jwksUrl', undefined);
    Reflect.set(source, 'accountDiscovery', { mode: 'none' });
    Reflect.set(source, 'maxConcurrentUpstreamRequests', 1);
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    const provider = new OAuth2BrokerProvider({
      providerInstances: registry,
      clientSecrets: {
        resolve: async () => 'secret',
      },
      clock: providerClock(),
      httpClient: new OAuth2NativeHttpClient({
        providerInstances: registry,
      }),
    });
    try {
      await expect(exchange(provider, instance)).rejects.toMatchObject({
        code: 'upstream_response_too_large',
      });
      await expect(exchange(provider, instance)).resolves.toMatchObject({
        providerAccountId: 'account-1',
      });
    } finally {
      await close(server);
    }
  });
});
