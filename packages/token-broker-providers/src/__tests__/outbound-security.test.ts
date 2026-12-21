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
import {
  ProviderInstanceRegistry,
  ProviderOperationDeadline,
  type ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import {
  OAuth2NativeHttpClient,
  type OAuth2HttpRequest,
} from '../oauth2/http-client.js';
import { oauth2Config } from './oauth2-test-helpers.js';

const profiles: readonly OAuth2HttpRequest['responseLimit'][] = [
  'token',
  'revocation',
  'jwks',
  'account-discovery',
];

function resolved(config = oauth2Config()): {
  readonly registry: ProviderInstanceRegistry;
  readonly instance: ResolvedBrokerOAuth2ProviderInstanceConfig;
} {
  const registry = new ProviderInstanceRegistry([config]);
  const instance = registry.resolveRequired('provider-1');
  if (instance.configKind !== 'broker-oauth2') {
    throw new Error('expected OAuth2 provider instance');
  }
  return { registry, instance };
}

function request(
  instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
  profile: OAuth2HttpRequest['responseLimit'],
): OAuth2HttpRequest {
  const url = profile === 'token'
    ? instance.tokenUrl
    : profile === 'revocation'
      ? instance.revocationUrl
      : profile === 'jwks'
        ? instance.jwksUrl
        : instance.accountDiscovery?.mode === 'json-endpoint'
          ? instance.accountDiscovery.url
          : undefined;
  if (url === undefined) {
    throw new Error('profile URL unavailable');
  }
  return {
    providerInstance: instance,
    url,
    method: profile === 'revocation' ? 'POST' : 'GET',
    headers: {},
    responseLimit: profile,
    deadline: new ProviderOperationDeadline(
      instance,
      new AbortController().signal,
    ),
  };
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('expected TCP server address');
  }
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

describe('OAuth2 outbound security', () => {
  it.each(profiles)(
    'rejects private DNS before dispatch for %s',
    async profile => {
      const { registry, instance } = resolved();
      const client = new OAuth2NativeHttpClient({
        providerInstances: registry,
        resolveDns: async () => [{ address: '169.254.169.254', family: 4 }],
      });
      await expect(client.request(request(instance, profile)))
        .rejects.toMatchObject({ code: 'provider_configuration_error' });
    },
  );

  it('rejects a whole DNS set when one address is private', async () => {
    const { registry, instance } = resolved();
    const client = new OAuth2NativeHttpClient({
      providerInstances: registry,
      resolveDns: async () => [
        { address: '8.8.8.8', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    });
    await expect(client.request(request(instance, 'token')))
      .rejects.toMatchObject({ code: 'provider_configuration_error' });
  });

  it.each([
    '[::ffff:127.0.0.1]',
    '[::ffff:10.0.0.1]',
    '[::ffff:169.254.169.254]',
  ])('rejects an IPv4-mapped private literal %s', async hostname => {
    const source = oauth2Config();
    const target = new URL(`https://${hostname}/token`);
    const origin = target.origin;
    Reflect.set(source, 'allowedApiOrigins', [origin, 'https://api.test']);
    Reflect.set(source, 'tokenUrl', target.href);
    const { registry, instance } = resolved(source);
    const client = new OAuth2NativeHttpClient({
      providerInstances: registry,
    });
    await expect(client.request(request(instance, 'token')))
      .rejects.toMatchObject({ code: 'provider_configuration_error' });
  });

  it('rejects caller URL replacement before dispatch', async () => {
    const { registry, instance } = resolved();
    const client = new OAuth2NativeHttpClient({
      providerInstances: registry,
      resolveDns: async () => [{ address: '8.8.8.8', family: 4 }],
    });
    const original = request(instance, 'token');
    await expect(client.request({
      ...original,
      url: 'https://issuer.test/other',
    })).rejects.toMatchObject({ code: 'provider_configuration_error' });
  });

  it.each(profiles)(
    'rejects redirects without reading the body for %s',
    async profile => {
      const server = createServer((_, response) => {
        response.statusCode = 302;
        response.setHeader('Location', 'https://169.254.169.254/canary');
        response.end('REDIRECT-BODY-CANARY');
      });
      const port = await listen(server);
      const origin = `http://127.0.0.1:${port}`;
      const source = oauth2Config();
      Reflect.set(source, 'allowPrivateEndpoints', true);
      Reflect.set(source, 'allowedApiOrigins', [origin]);
      Reflect.set(source, 'tokenUrl', `${origin}/token`);
      Reflect.set(source, 'revocationUrl', `${origin}/revoke`);
      Reflect.set(source, 'jwksUrl', `${origin}/jwks`);
      Reflect.set(source, 'accountDiscovery', {
        mode: 'json-endpoint',
        url: `${origin}/me`,
        accountIdPath: ['id'],
      });
      const { registry, instance } = resolved(source);
      const client = new OAuth2NativeHttpClient({
        providerInstances: registry,
      });
      try {
        await expect(client.request(request(instance, profile)))
          .rejects.toMatchObject({ code: 'upstream_redirect_rejected' });
      } finally {
        await close(server);
      }
    },
  );

  it('permits only the explicitly configured private loopback target', async () => {
    const server = createServer((_, response) => {
      response.statusCode = 200;
      response.end('{}');
    });
    const port = await listen(server);
    const origin = `http://127.0.0.1:${port}`;
    const source = oauth2Config();
    Reflect.set(source, 'allowPrivateEndpoints', true);
    Reflect.set(source, 'allowedApiOrigins', [origin]);
    Reflect.set(source, 'tokenUrl', `${origin}/token`);
    Reflect.set(source, 'accountDiscovery', { mode: 'none' });
    const { registry, instance } = resolved(source);
    const client = new OAuth2NativeHttpClient({
      providerInstances: registry,
    });
    try {
      const result = await client.request(request(instance, 'token'));
      expect(result.status).toBe(200);
      expect(new TextDecoder().decode(result.body)).toBe('{}');
    } finally {
      await close(server);
    }
  });
});
