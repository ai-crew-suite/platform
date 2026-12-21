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
import { describe, expect, it, vi } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import type {
  ConnectionBindingPort,
} from '@ai-crew-suite/token-broker-client';
import {
  TokenBrokerClientError,
} from '@ai-crew-suite/token-broker-client';
import {
  createTokenBrokerConnectionLookup,
  resolveRunConnectionBindings,
} from '../connection-bindings.js';

const tenantRef = createTenantRef('tenant-a');
const principal = {
  kind: 'user',
  entityRef: 'user:default/alice',
} satisfies {
  readonly kind: 'user';
  readonly entityRef: string;
};

describe('connection binding transport adapter', () => {
  it('injects the binding port and preserves admission consistency checks', async () => {
    const lookupConnection = vi.fn<ConnectionBindingPort['lookupConnection']>(
      async () => ({
        connectionId: 'connection-1',
        tenantRef,
        principal,
        providerInstanceId: 'github',
        status: 'connected',
      }),
    );
    const binding: ConnectionBindingPort = {
      lookupConnection,
      verifyReauth: vi.fn<ConnectionBindingPort['verifyReauth']>(
        async () => ({ outcome: 'verified' }),
      ),
    };
    const identity = {
      identityVersion: 1,
      tenantRef,
      initiator: principal,
      connectionBindings: [],
    } satisfies Parameters<typeof resolveRunConnectionBindings>[0]['identity'];
    const result = await resolveRunConnectionBindings({
      identity,
      requiredCapabilities: ['github.read'],
      tenantRef,
      principal,
      connectionIds: ['connection-1'],
      capabilityCatalog: {
        get: () => ({ supportedStandings: ['user'] }),
      },
      connectionLookup: createTokenBrokerConnectionLookup(binding),
    });
    const call = lookupConnection.mock.calls[0];
    expect(call?.[0]).toEqual({
      tenantRef,
      principal,
      connectionIds: ['connection-1'],
    });
    expect(call?.[1]).toBeInstanceOf(AbortSignal);
    expect(result.connectionBindings).toEqual([{
      connectionId: 'connection-1',
      providerInstanceId: 'github',
      standing: 'user',
    }]);
  });

  it('maps uniform client denial to the run-admission 404', async () => {
    const binding: ConnectionBindingPort = {
      lookupConnection: vi.fn<ConnectionBindingPort['lookupConnection']>(
        async () => ({
          status: 'denied',
          reason: 'connection_unavailable',
        }),
      ),
      verifyReauth: vi.fn<ConnectionBindingPort['verifyReauth']>(
        async () => ({ outcome: 'not_completed' }),
      ),
    };
    const lookup = createTokenBrokerConnectionLookup(binding);
    await expect(lookup.listForPrincipal({
      tenantRef,
      principal,
      connectionIds: ['missing'],
    })).rejects.toMatchObject({
      status: 404,
      code: 'CONNECTION_NOT_FOUND',
    });
  });

  it('does not reinterpret a plural broker response at the plugin boundary', async () => {
    const binding: ConnectionBindingPort = {
      lookupConnection: vi.fn<ConnectionBindingPort['lookupConnection']>(
        async () => {
          throw new TokenBrokerClientError(
            'TOKEN_BROKER_PROTOCOL_INVALID',
            200,
          );
        },
      ),
      verifyReauth: vi.fn<ConnectionBindingPort['verifyReauth']>(
        async () => ({ outcome: 'not_completed' }),
      ),
    };
    const lookup = createTokenBrokerConnectionLookup(binding);
    await expect(lookup.listForPrincipal({
      tenantRef,
      principal,
      connectionIds: ['connection-1'],
    })).rejects.toMatchObject({
      status: 503,
      code: 'CONNECTION_LOOKUP_UNAVAILABLE',
    });
  });
});
