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
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  InMemoryBrokerCredentialProviderRegistry,
  ProviderInstanceRegistry,
  registerKeyProtectionPolicy,
  type BrokerCredentialProvider,
  type CredentialStore,
  type KeyHealth,
  type KeyHealthRequest,
  type KeyProtectionProvider,
  type KeyReference,
  type RewrapKeyInput,
  type UnwrapKeyInput,
  type WrapKeyInput,
} from '@ai-crew-suite/token-broker-runtime';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { upsertServiceCredential } from '../service-credential.js';

const tenantRef = createTenantRef('tenant-a');

class RecordingKms implements KeyProtectionProvider {
  public readonly providerId = 'test-kms';
  public readonly dekSizes: number[] = [];
  public readonly dekHashes: string[] = [];

  public constructor() {
    registerKeyProtectionPolicy(this, {
      activeProviderId: this.providerId,
      allowedKekIds: new Set(['kek-1']),
      knownKekVersions: new Map([['kek-1', new Set(['v1'])]]),
      approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
    });
  }

  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    this.dekSizes.push(input.plaintextDek.byteLength);
    this.dekHashes.push(createHash('sha256')
      .update(input.plaintextDek)
      .digest('hex'));
    return {
      kekProvider: this.providerId,
      kekId: 'kek-1',
      kekVersion: 'v1',
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: Buffer.alloc(32, 9).toString('base64url'),
    };
  }

  public async unwrapKey(_input: UnwrapKeyInput): Promise<Uint8Array> {
    return Buffer.alloc(32, 1);
  }

  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    return {
      kekProvider: this.providerId,
      kekId: 'kek-1',
      kekVersion: 'v1',
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: input.wrappedKey.wrappedDek,
    };
  }

  public async getKeyHealth(_input: KeyHealthRequest): Promise<KeyHealth> {
    return { kekId: 'kek-1', kekVersion: 'v1', enabled: true };
  }
}

function provider(onResolve: () => void): BrokerCredentialProvider {
  return {
    providerType: 'oauth2',
    resolveServiceCredential: async () => {
      onResolve();
      return {
        accessToken: 'secret-access-token',
        tokenType: 'Bearer',
        providerAccountId: 'raw-provider-account',
        issuedAt: new Date('2026-01-01T00:00:00.000Z'),
        expiresAt: new Date('2026-01-02T00:00:00.000Z'),
        grantedScopes: ['repo:read'],
      };
    },
    exchangeCode: async () => {
      throw new Error('unused');
    },
    refreshCredential: async () => ({ status: 'transient_failure' }),
    revokeGrant: async () => 'revoked',
    exchangeIntent: async () => {
      throw new Error('unused');
    },
  };
}

describe('service credential orchestration', () => {
  it('creates and rotates with fresh key material and no secret response', async () => {
    let generation = 0;
    let providerCalls = 0;
    let connectionId = '';
    const commits: {
      readonly expectedGeneration?: number;
      readonly encryptedConnectionId: string;
      readonly encryptedGeneration: number;
    }[] = [];
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => undefined,
      getConnectionMetadataByIdentity: async () => generation === 0
        ? undefined
        : {
            connectionId,
            tenantRef,
            principal: {
              kind: 'service',
              servicePrincipalId: 'service-1',
            },
            providerInstanceId: 'oauth-1',
            providerAccountId: 'service-1',
            status: 'connected',
            generation,
            grantedPermissions: ['repo:read'],
          },
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async input => {
        commits.push({
          expectedGeneration: input.expectedGeneration,
          encryptedConnectionId: input.encryptedCredential.connectionId,
          encryptedGeneration: input.encryptedCredential.generation,
        });
        generation = input.encryptedCredential.generation;
        connectionId = input.encryptedCredential.connectionId;
        return {
          status: 'committed',
          connectionId,
          generation,
        };
      },
      listPrincipalConnections: async () => [],
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const instances = new ProviderInstanceRegistry([{
      configKind: 'broker-oauth2',
      providerInstanceId: 'oauth-1',
      displayName: 'OAuth',
      dialectId: 'rfc6749-oidc',
      providerType: 'oauth2',
      clientId: 'client-1',
      authorizationUrl: 'https://issuer.example/authorize',
      issuer: 'https://issuer.example',
      redirectUri: 'https://broker.example/callback',
      tokenUrl: 'https://issuer.example/token',
      revocationUrl: 'https://issuer.example/revoke',
      clientSecretRef: 'secret-ref',
      defaultScopes: ['repo:read'],
      allowedScopes: ['repo:read'],
      allowedApiOrigins: ['https://api.example'],
      serviceCredential: {
        grantType: 'client_credentials',
        providerAccountId: 'upstream-account',
      },
      pkceMethod: 'S256',
    }]);
    const kms = new RecordingKms();
    const dependencies = {
      store,
      keyProtectionProvider: kms,
      providers: new InMemoryBrokerCredentialProviderRegistry([
        provider(() => { providerCalls += 1; }),
      ]),
      providerInstances: instances,
    };
    const first = await upsertServiceCredential({
      tenantRef,
      principal: { kind: 'service', servicePrincipalId: 'service-1' },
      providerInstanceId: 'oauth-1',
      destinationOrigin: 'https://api.example',
      requiredScopes: ['repo:read'],
    }, dependencies, new AbortController().signal);
    const second = await upsertServiceCredential({
      tenantRef,
      principal: { kind: 'service', servicePrincipalId: 'service-1' },
      providerInstanceId: 'oauth-1',
      destinationOrigin: 'https://api.example',
      requiredScopes: ['repo:read'],
      expectedGeneration: 1,
    }, dependencies, new AbortController().signal);
    expect(first).toEqual({
      connectionId,
      generation: 1,
      status: 'created',
    });
    expect(second).toEqual({
      connectionId,
      generation: 2,
      status: 'rotated',
    });
    expect(commits.map(commit => commit.expectedGeneration)).toEqual([0, 1]);
    expect(kms.dekSizes).toEqual([32, 32]);
    expect(kms.dekHashes[0]).not.toBe(kms.dekHashes[1]);
    expect(providerCalls).toBe(2);
    expect(JSON.stringify(second)).not.toContain('secret-access-token');
  });

  it('rejects a scope above the startup ceiling before provider resolution', async () => {
    let providerCalls = 0;
    const kms = new RecordingKms();
    const instances = new ProviderInstanceRegistry([{
      configKind: 'broker-oauth2',
      providerInstanceId: 'oauth-1',
      displayName: 'OAuth',
      dialectId: 'rfc6749-oidc',
      providerType: 'oauth2',
      clientId: 'client-1',
      authorizationUrl: 'https://issuer.example/authorize',
      issuer: 'https://issuer.example',
      redirectUri: 'https://broker.example/callback',
      tokenUrl: 'https://issuer.example/token',
      clientSecretRef: 'secret-ref',
      defaultScopes: ['repo:read'],
      allowedScopes: ['repo:read'],
      allowedApiOrigins: ['https://api.example'],
      pkceMethod: 'S256',
      serviceCredential: {
        grantType: 'client_credentials',
        providerAccountId: 'account',
      },
    }]);
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => undefined,
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async () => {
        throw new Error('custody must not run');
      },
      listPrincipalConnections: async () => [],
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    await expect(upsertServiceCredential({
      tenantRef,
      principal: { kind: 'service', servicePrincipalId: 'service-1' },
      providerInstanceId: 'oauth-1',
      destinationOrigin: 'https://api.example',
      requiredScopes: ['repo:write'],
    }, {
      store,
      keyProtectionProvider: kms,
      providers: new InMemoryBrokerCredentialProviderRegistry([
        provider(() => { providerCalls += 1; }),
      ]),
      providerInstances: instances,
    }, new AbortController().signal)).rejects.toMatchObject({
      body: { code: 'INVALID_SERVICE_CREDENTIAL_REQUEST' },
    });
    expect(providerCalls).toBe(0);
  });
});
