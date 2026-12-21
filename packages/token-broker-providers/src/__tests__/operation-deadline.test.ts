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
import { describe, expect, it } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  ProviderInstanceRegistry,
  type TimeoutScheduler,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuth2HttpClient,
  OAuth2HttpRequest,
  OAuth2HttpResult,
} from '../oauth2/http-client.js';
import { OAuth2BrokerProvider } from '../oauth2/provider.js';
import { oauth2Config, providerClock } from './oauth2-test-helpers.js';

class ControlledScheduler implements TimeoutScheduler {
  private nextHandle = 0;
  private elapsed = 0;
  public readonly delays: number[] = [];
  public active = 0;

  public now(): number {
    return this.elapsed;
  }

  public setTimeout(
    _callback: () => void,
    delayMs: number,
  ): number {
    this.nextHandle += 1;
    this.delays.push(delayMs);
    this.active += 1;
    return this.nextHandle;
  }

  public clearTimeout(_handle: number | ReturnType<typeof setTimeout>): void {
    this.active = Math.max(0, this.active - 1);
  }

  public advance(milliseconds: number): void {
    this.elapsed += milliseconds;
  }
}

class DeadlineHttpClient implements OAuth2HttpClient {
  public readonly signals: AbortSignal[] = [];

  public constructor(private readonly scheduler: ControlledScheduler) {}

  public async request(input: OAuth2HttpRequest): Promise<OAuth2HttpResult> {
    const request = input.deadline.requestSignal();
    this.signals.push(request.signal);
    request.dispose();
    if (this.signals.length === 1) {
      this.scheduler.advance(700);
    }
    return input.responseLimit === 'token'
      ? {
          status: 200,
          headers: Object.freeze({}),
          body: new TextEncoder().encode(JSON.stringify({
            access_token: 'access',
            expires_in: 60,
            scope: 'read',
          })),
        }
      : {
          status: 200,
          headers: Object.freeze({}),
          body: new TextEncoder().encode(JSON.stringify({ id: 'account-1' })),
        };
  }
}

describe('OAuth2 operation deadlines', () => {
  const lifecycleOperations = [
    'exchange',
    'refresh',
    'service',
    'revocation',
  ] satisfies readonly string[];

  it.each(lifecycleOperations)(
    'creates one operation timer for %s',
    async operation => {
      const source = oauth2Config();
      Reflect.set(source, 'accountDiscovery', { mode: 'none' });
      Reflect.set(source, 'serviceCredential', {
        grantType: 'client_credentials',
        providerAccountId: 'account-1',
      });
      const registry = new ProviderInstanceRegistry([source]);
      const instance = registry.resolveRequired('provider-1');
      if (instance.configKind !== 'broker-oauth2') {
        throw new Error('expected OAuth2 config');
      }
      const scheduler = new ControlledScheduler();
      const provider = new OAuth2BrokerProvider({
        providerInstances: registry,
        clientSecrets: {
          resolve: async () => 'secret',
        },
        clock: providerClock(),
        httpClient: new DeadlineHttpClient(scheduler),
        scheduler,
      });
      const signal = new AbortController().signal;
      if (operation === 'exchange') {
        await provider.exchangeCode({
          tenantRef: createTenantRef('tenant-a'),
          principal: { kind: 'user', entityRef: 'user:alice' },
          providerInstance: instance,
          authorizationCode: 'code',
          redirectUri: instance.redirectUri,
          requestedScopes: ['read'],
          expectedProviderAccountId: 'account-1',
        }, signal);
      } else if (operation === 'refresh') {
        await provider.refreshCredential({
          tenantRef: createTenantRef('tenant-a'),
          principal: { kind: 'user', entityRef: 'user:alice' },
          connectionId: 'connection-1',
          providerInstance: instance,
          refreshToken: 'refresh',
          providerAccountId: 'account-1',
          requiredScopes: ['read'],
        }, signal);
      } else if (operation === 'service') {
        await provider.resolveServiceCredential({
          tenantRef: createTenantRef('tenant-a'),
          principal: {
            kind: 'service',
            servicePrincipalId: 'service:test',
          },
          providerInstance: instance,
          destinationOrigin: 'https://api.test',
          requiredScopes: ['read'],
        }, signal);
      } else {
        await provider.revokeGrant({
          tenantRef: createTenantRef('tenant-a'),
          principal: { kind: 'user', entityRef: 'user:alice' },
          providerInstance: instance,
          accessToken: 'access',
          connectionId: 'connection-1',
        }, signal);
      }
      expect(scheduler.delays.filter(delay => delay === 2_000)).toHaveLength(1);
      expect(scheduler.active).toBe(0);
    },
  );

  it('shares one operation budget and gives later steps only remaining time', async () => {
    const source = oauth2Config();
    Reflect.set(source, 'requestTimeoutMs', 500);
    Reflect.set(source, 'totalOperationTimeoutMs', 1_000);
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    const scheduler = new ControlledScheduler();
    const httpClient = new DeadlineHttpClient(scheduler);
    const provider = new OAuth2BrokerProvider({
      providerInstances: registry,
      clientSecrets: {
        resolve: async () => 'secret',
      },
      clock: providerClock(),
      httpClient,
      scheduler,
    });
    await provider.exchangeCode({
      tenantRef: createTenantRef('tenant-a'),
      principal: { kind: 'user', entityRef: 'user:alice' },
      providerInstance: instance,
      authorizationCode: 'code',
      redirectUri: instance.redirectUri,
      requestedScopes: ['read'],
      expectedProviderAccountId: 'account-1',
    }, new AbortController().signal);
    expect(httpClient.signals).toHaveLength(2);
    expect(scheduler.delays).toEqual([1_000, 500, 300]);
    expect(scheduler.active).toBe(0);
  });

  it('composes caller abort into every request signal', async () => {
    const source = oauth2Config();
    Reflect.set(source, 'accountDiscovery', { mode: 'none' });
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    const scheduler = new ControlledScheduler();
    const httpClient = new DeadlineHttpClient(scheduler);
    const provider = new OAuth2BrokerProvider({
      providerInstances: registry,
      clientSecrets: {
        resolve: async () => 'secret',
      },
      clock: providerClock(),
      httpClient,
      scheduler,
    });
    const caller = new AbortController();
    caller.abort();
    await provider.exchangeCode({
      tenantRef: createTenantRef('tenant-a'),
      principal: { kind: 'user', entityRef: 'user:alice' },
      providerInstance: instance,
      authorizationCode: 'code',
      redirectUri: instance.redirectUri,
      requestedScopes: ['read'],
      expectedProviderAccountId: 'account-1',
    }, caller.signal);
    expect(httpClient.signals[0]?.aborted).toBe(true);
    expect(scheduler.active).toBe(0);
  });
});
