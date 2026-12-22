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
import { randomBytes } from 'node:crypto';
import { ConfigReader } from '@backstage/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerExternalBrokerBundle,
  type CredentialLease,
} from '@ai-crew-suite/token-broker-client';
import platformPlugin from '../plugin.js';

const mocks = vi.hoisted(() => ({
  boot: vi.fn(),
  end: vi.fn(),
  verify: vi.fn(),
  localBrokerClient: vi.fn(),
  localBindingClient: vi.fn(),
  localManagementClient: vi.fn(),
  localCallbackExchangeClient: vi.fn(),
  oauthConsentStore: vi.fn(),
}));

vi.mock('pg', () => ({
  Pool: class {
    public end = mocks.end;

    public async query<Row extends Record<string, unknown>>(): Promise<{
      readonly rows: Row[];
      readonly rowCount: number;
    }> {
      const rows: Row[] = JSON.parse('[{"valid":true,"connected":1}]');
      return { rows, rowCount: 1 };
    }
  },
}));

vi.mock('@ai-crew-suite/token-broker-client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@ai-crew-suite/token-broker-client')>();
  return {
    ...actual,
    HttpTokenBrokerClient: class {
      public constructor() {
        mocks.localBrokerClient();
      }
    },
    ConnectionBindingClient: class {
      public constructor() {
        mocks.localBindingClient();
      }
    },
    ConnectionManagementClient: class {
      public constructor() {
        mocks.localManagementClient();
      }
    },
    OAuthCallbackExchangeClient: class {
      public constructor() {
        mocks.localCallbackExchangeClient();
      }
    },
  };
});

vi.mock('@ai-crew-suite/storage-postgres', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@ai-crew-suite/storage-postgres')>();
  return {
    ...actual,
    PersistenceBootRegistry: class {
      public register(): void {}

      public async boot(): Promise<void> {
        await mocks.boot();
      }
    },
    PostgresOAuthConsentFlowStore: class {
      public constructor() {
        mocks.oauthConsentStore();
      }
    },
  };
});

vi.mock('@ai-crew-suite/temporal-adapter/client', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@ai-crew-suite/temporal-adapter/client')>();
  return {
    ...actual,
    TemporalRunGateway: class {
      public static async create() {
        return {
          close: async () => undefined,
        };
      }
    },
  };
});

vi.mock('../database-privileges.js', () => ({
  verifyPlatformBackendDatabasePrivileges: mocks.verify,
}));

interface PluginRegistration {
  readonly init: {
    readonly func: (services: object) => Promise<void>;
  };
  readonly extensionPoints: readonly {
    readonly factory: () => unknown;
  }[];
}

function registrations(plugin: unknown): readonly PluginRegistration[] {
  if (typeof plugin !== 'object' || plugin === null) {
    throw new Error('Platform plugin is invalid');
  }
  const getRegistrations = Reflect.get(plugin, 'getRegistrations');
  if (typeof getRegistrations !== 'function') {
    throw new Error('Platform plugin registrations are unavailable');
  }
  const registrationsResult: unknown = getRegistrations();
  if (!Array.isArray(registrationsResult)) {
    throw new Error('Platform plugin registrations are invalid');
  }
  return registrationsResult.every(entry =>
    typeof entry === 'object' &&
    entry !== null &&
    typeof Reflect.get(entry, 'init') === 'object' &&
    Reflect.get(entry, 'init') !== null &&
    Array.isArray(Reflect.get(entry, 'extensionPoints'))
  ) ? registrationsResult : [];
}

function registeredExternalClientSetter(): (bundle: unknown) => void {
  const registration = platformRegistrations[0];
  const extension = registration?.extensionPoints[0]?.factory();
  if (
    typeof extension !== 'object' ||
    extension === null
  ) {
    throw new Error('Token broker extension is unavailable');
  }
  const setClient = Reflect.get(extension, 'setClient');
  if (typeof setClient !== 'function') {
    throw new Error('Token broker extension setter is unavailable');
  }
  return bundle => {
    Reflect.apply(setClient, extension, [bundle]);
  };
}

const platformRegistrations = registrations(platformPlugin);
const init = platformRegistrations[0]?.init.func;
if (!init) throw new Error('Platform plugin initialization is missing');

describe('platform plugin startup', () => {
  const token = randomBytes(32).toString('base64url');
  const services = {
    httpRouter: {},
    httpAuth: { credentials: vi.fn() },
    permissions: { authorize: vi.fn() },
    logger: {},
    lifecycle: {},
  };

  beforeEach(() => {
    mocks.verify.mockReset();
    mocks.verify.mockResolvedValue(undefined);
    mocks.boot.mockReset();
    mocks.end.mockReset();
    mocks.localBrokerClient.mockReset();
    mocks.localBindingClient.mockReset();
    mocks.localManagementClient.mockReset();
    mocks.localCallbackExchangeClient.mockReset();
    mocks.oauthConsentStore.mockReset();
  });

  it('fails before opening connections when tenant, auth or internal credentials are missing or unsafe', async () => {
    const config = (tenantId: string | undefined, internalServiceToken: string | undefined, enabled = true) =>
      new ConfigReader({
        aiCrewSuite: {
          ...(tenantId === undefined ? {} : { tenantId }),
          ...(internalServiceToken === undefined ? {} : { internalServiceToken }),
        },
        permission: { enabled },
      });

    await expect(init({ ...services, config: config(undefined, token) })).rejects.toThrow('tenantId');
    await expect(init({ ...services, config: config(' ', token) })).rejects.toThrow('tenantId');
    await expect(init({ ...services, httpAuth: undefined, config: config('tenant-a', token) })).rejects.toThrow('httpAuth');
    await expect(init({ ...services, permissions: undefined, config: config('tenant-a', token) })).rejects.toThrow('PermissionsService');
    await expect(init({ ...services, config: config('tenant-a', token, false) })).rejects.toThrow('PermissionsService');
    await expect(init({
      ...services,
      config: new ConfigReader({
        aiCrewSuite: { tenantId: 'tenant-a', internalServiceToken: token },
        permission: { enabled: true },
        backend: { auth: { dangerouslyDisableDefaultAuthPolicy: true } },
      }),
    })).rejects.toThrow('authentication policy');
    await expect(init({ ...services, config: config('tenant-a', undefined) })).rejects.toThrow('internal service token');
    await expect(init({ ...services, config: config('tenant-a', 'short') })).rejects.toThrow('internal service token');
    await expect(init({ ...services, config: config('tenant-a', 'replace-me-with-a-random-secret-for-production-123') })).rejects.toThrow('internal service token');
    await expect(init({ ...services, config: config('tenant-a', token) })).rejects.toThrow('temporal.address');
  });

  it('validates rate-limit values before opening external connections', async () => {
    const config = new ConfigReader({
      aiCrewSuite: {
        tenantId: 'tenant-a',
        internalServiceToken: token,
        rateLimit: {
          windowSeconds: 0,
          maxRequests: 10,
        },
      },
      permission: { enabled: true },
    });

    await expect(init({ ...services, config })).rejects.toThrow(
      'aiCrewSuite.rateLimit.windowSeconds must be a positive integer',
    );
  });

  it('rejects invalid custody grants before store boot', async () => {
    const config = new ConfigReader({
      aiCrewSuite: {
        tenantId: 'tenant-a',
        internalServiceToken: token,
        temporal: {
          address: 'localhost:7233',
          allowInsecurePlaintext: true,
        },
        postgres: { connectionString: 'postgres://localhost/platform' },
      },
      permission: { enabled: true },
    });
    mocks.verify.mockRejectedValue(
      new Error('PLATFORM_BACKEND_DATABASE_PRIVILEGES_INVALID'),
    );

    await expect(init({
      ...services,
      lifecycle: { addShutdownHook: vi.fn() },
      config,
    })).rejects.toThrow('PLATFORM_BACKEND_DATABASE_PRIVILEGES_INVALID');
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mocks.boot).not.toHaveBeenCalled();
  });

  it('rejects a missing external bundle before any external contact', async () => {
    const config = new ConfigReader({
      aiCrewSuite: {
        tenantId: 'tenant-a',
        internalServiceToken: token,
        tokenBroker: {
          mode: 'external-broker',
          externalProvider: 'oidc',
        },
      },
      permission: { enabled: true },
    });

    await expect(init({ ...services, config })).rejects.toThrow(
      'EXTERNAL_BROKER_FALLBACK_PROHIBITED',
    );
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.boot).not.toHaveBeenCalled();
  });

  it('rejects numeric protocol mismatches during registration', () => {
    const acquire = {
      acquire: async (): Promise<CredentialLease> => ({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
      resolve: async (): Promise<CredentialLease> => ({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
    };
    const bundle = {
      protocolVersion: 2,
      acquire,
    };
    Reflect.apply(registerExternalBrokerBundle, undefined, [
      bundle,
      {
        externalProvider: 'oidc',
        implementationPackage: '@example/external-oidc',
        implementationVersion: '1.0.0',
        protocolVersion: 1,
        workloadIdentity: {
          kind: 'service-account',
          assumptions: 'workload identity only',
        },
        consent: 'unsupported',
        optionalCapabilities: {
          binding: false,
          management: false,
          consent: false,
        },
      },
    ]);

    expect(() => registeredExternalClientSetter()(bundle)).toThrow(
      'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH',
    );
  });

  it('starts externally with zero local custody and rejects provider mismatch first', async () => {
    const acquire = {
      acquire: async (): Promise<CredentialLease> => ({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
      resolve: async (): Promise<CredentialLease> => ({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
    };
    const bundle = registerExternalBrokerBundle({
      protocolVersion: 1,
      acquire,
    }, {
      externalProvider: 'oidc',
      implementationPackage: '@example/external-oidc',
      implementationVersion: '1.0.0',
      protocolVersion: 1,
      workloadIdentity: {
        kind: 'service-account',
        assumptions: 'workload identity only',
      },
      consent: 'unsupported',
      optionalCapabilities: {
        binding: false,
        management: false,
        consent: false,
      },
    });
    registeredExternalClientSetter()(bundle);
    process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY_VERSION'] = '1';
    process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY'] =
      randomBytes(32).toString('base64');
    const startupInfo = vi.fn();
    const externalServices = {
      ...services,
      httpRouter: {
        addAuthPolicy: vi.fn(),
        use: vi.fn(),
      },
      logger: {
        info: startupInfo,
        error: vi.fn(),
      },
      lifecycle: {
        addShutdownHook: vi.fn(),
      },
    };
    const validConfig = new ConfigReader({
      aiCrewSuite: {
        tenantId: 'tenant-a',
        internalServiceToken: token,
        temporal: {
          address: 'localhost:7233',
          allowInsecurePlaintext: true,
        },
        postgres: {
          connectionString: 'postgres://localhost/platform',
        },
        tokenBroker: {
          mode: 'external-broker',
          externalProvider: 'oidc',
        },
      },
      permission: { enabled: true },
    });

    await expect(init({
      ...externalServices,
      config: validConfig,
    })).resolves.toBeUndefined();
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mocks.boot).toHaveBeenCalledTimes(1);
    expect(mocks.localBrokerClient).not.toHaveBeenCalled();
    expect(mocks.localBindingClient).not.toHaveBeenCalled();
    expect(mocks.localManagementClient).not.toHaveBeenCalled();
    expect(mocks.localCallbackExchangeClient).not.toHaveBeenCalled();
    expect(mocks.oauthConsentStore).not.toHaveBeenCalled();
    expect(startupInfo).toHaveBeenCalledWith(
      'External token broker adapter initialized',
      expect.objectContaining({
        diagnosticCode: 'EXTERNAL_ADAPTER_READY',
        mode: 'external-broker',
        externalProvider: 'oidc',
        implementationPackage: '@example/external-oidc',
        protocolCompatibility: 'compatible',
        fallbackState: 'disabled',
      }),
    );
    expect(JSON.stringify(startupInfo.mock.calls)).not.toContain(token);
    expect(JSON.stringify(startupInfo.mock.calls)).not.toContain(
      process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY'],
    );
    mocks.verify.mockClear();
    mocks.boot.mockClear();
    const config = new ConfigReader({
      aiCrewSuite: {
        tenantId: 'tenant-a',
        internalServiceToken: token,
        tokenBroker: {
          mode: 'external-broker',
          externalProvider: 'vault',
        },
      },
      permission: { enabled: true },
    });

    await expect(init({ ...services, config })).rejects.toThrow(
      'EXTERNAL_ADAPTER_PROVIDER_MISMATCH',
    );
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.boot).not.toHaveBeenCalled();
    delete process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY'];
    delete process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY_VERSION'];
  });
});
