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
import {
  coreServices,
  createBackendPlugin,
  createExtensionPoint,
} from '@backstage/backend-plugin-api';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import type express from 'express';
import type {
  AuditLogSink,
  CapabilityDescriptor,
  StandingMode,
  RunStore,
  RevisionCatalogStore,
  SessionStore,
  ArtifactSink,
  TenantResolver,
  VerifiedCaller,
} from '@ai-crew-suite/workflow-core';
import {
  PostgresAuditLogSink,
  PostgresArtifactSink,
  PostgresFinOpsLedgerStore,
  PostgresRevisionCatalogStore,
  PostgresRunStore,
  PostgresSessionStore,
  EnvironmentArtifactEncryptionKeyProvider,
  PersistenceBootRegistry,
  createDefaultUpcasterRegistry,
} from '@ai-crew-suite/storage-postgres';
import {
  TemporalRunGateway,
} from '@ai-crew-suite/temporal-adapter/client';
import { validateTemporalConnectionConfig } from '@ai-crew-suite/temporal-adapter';
import {
  createInternalServiceVerifier,
  resolveIngress,
  validateIngressBindings,
  validateInternalServiceToken,
} from './auth/ingress.js';
import { createTokenBrokerConnectionLookup } from './auth/connection-bindings.js';
import { createPublicRouter } from './routes/public-routes.js';
import { createInternalRouter } from './routes/internal-routes.js';

/** Runtime store registrations exposed by the fixed Backstage store extension point. */
export interface RuntimeStoreExtensionPoint {
  readonly registerRunStore: (store: RunStore) => void;
  readonly registerSessionStore: (store: SessionStore) => void;
  readonly registerArtifactSink: (store: ArtifactSink) => void;
  readonly registerRevisionCatalogStore: (store: RevisionCatalogStore) => void;
}

export const runtimeStoreExtensionPoint =
  createExtensionPoint<RuntimeStoreExtensionPoint>({
    id: 'ai-crew-suite.runtime-stores',
  });

export const auditLogSinkExtensionPoint =
  createExtensionPoint<{
    readonly register: (sink: AuditLogSink) => void;
  }>({
    id: 'ai-crew-suite.audit-log-sink',
  });

/** Creates a resolver that fails closed when no host tenant mapping exists. */
export function createConfiguredTenantResolver(
  tenantId: string,
): TenantResolver {
  const tenantRef = createTenantRef(tenantId);
  return {
    async resolve(_caller: VerifiedCaller) {
      return tenantRef;
    },
  };
}

/** Client-only Backstage control-plane plugin. */
export default createBackendPlugin({
  pluginId: 'platform',
  register(env) {
    env.registerInit({
      deps: {
        httpRouter: coreServices.httpRouter,
        httpAuth: coreServices.httpAuth,
        permissions: coreServices.permissions,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        lifecycle: coreServices.lifecycle,
      },
      async init({ httpRouter, httpAuth, permissions, config, logger, lifecycle }) {
        const tenantId = config.getOptionalString('aiCrewSuite.tenantId');
        if (!tenantId?.trim()) {
          throw new Error(
            'aiCrewSuite.tenantId is required; anonymous tenant fallback is forbidden',
          );
        }
        const tenantResolver = createConfiguredTenantResolver(tenantId);
        validateIngressBindings({
          tenantResolver,
          httpAuth,
          permissions,
          permissionsEnabled: config.getOptionalBoolean('permission.enabled'),
          defaultAuthPolicyDisabled: config.getOptionalBoolean(
            'backend.auth.dangerouslyDisableDefaultAuthPolicy',
          ),
        });
        const internalServiceToken = validateInternalServiceToken(
          config.getOptionalString('aiCrewSuite.internalServiceToken'),
        );

        const temporalAddress = config.getOptionalString(
          'aiCrewSuite.temporal.address',
        );
        const namespace = config.getOptionalString(
          'aiCrewSuite.temporal.namespace',
        ) ?? 'default';
        if (!temporalAddress) {
          throw new Error('aiCrewSuite.temporal.address is required');
        }
        const allowPlaintext =
          config.getOptionalBoolean('aiCrewSuite.temporal.allowInsecurePlaintext') ??
          false;
        const tlsEnabled =
          config.getOptionalBoolean('aiCrewSuite.temporal.tls') ??
          false;
        const validated = validateTemporalConnectionConfig({
          address: temporalAddress,
          namespace,
          tls: tlsEnabled,
          allowInsecurePlaintext: allowPlaintext,
        });

        const pgConnectionString = config.getOptionalString(
          'aiCrewSuite.postgres.connectionString',
        );
        if (!pgConnectionString) {
          throw new Error('aiCrewSuite.postgres.connectionString is required');
        }
        const pg = await import('pg');
        const pool = new pg.Pool({ connectionString: pgConnectionString });
        lifecycle.addShutdownHook(async () => pool.end());

        const artifactEncryption =
          new EnvironmentArtifactEncryptionKeyProvider();
        if (await artifactEncryption.activeKey(tenantId) === undefined) {
          throw new Error(
            'AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY and active version are required at boot',
          );
        }
        const runStore = new PostgresRunStore(pool, artifactEncryption);
        const revisionStore = new PostgresRevisionCatalogStore(pool);
        const auditSink = new PostgresAuditLogSink(pool);
        const sessionStore = new PostgresSessionStore(pool);
        const artifactSink = new PostgresArtifactSink(pool, artifactEncryption);
        const finOpsStore = new PostgresFinOpsLedgerStore(pool);
        const persistenceBoot = new PersistenceBootRegistry(
          pool,
          createDefaultUpcasterRegistry(),
        );
        persistenceBoot.register('RunStore', runStore);
        persistenceBoot.register('SessionStore', sessionStore);
        persistenceBoot.register('ArtifactSink', artifactSink);
        persistenceBoot.register('AuditLogSink', auditSink);
        await persistenceBoot.boot();
        void sessionStore;
        const temporal = await TemporalRunGateway.create(validated, runStore);
        const brokerLookupUrl = config.getOptionalString(
          'aiCrewSuite.tokenBroker.connectionLookupUrl',
        );
        const brokerServiceToken = config.getOptionalString(
          'aiCrewSuite.tokenBroker.internalServiceToken',
        );
        if (Boolean(brokerLookupUrl) !== Boolean(brokerServiceToken)) {
          throw new Error(
            'Token Broker connection lookup URL and service token must be configured together',
          );
        }
        const connectionLookup = brokerLookupUrl && brokerServiceToken
          ? createTokenBrokerConnectionLookup({
            url: brokerLookupUrl,
            internalServiceToken: brokerServiceToken,
          })
          : undefined;
        const capabilityDescriptors = new Map<
          string,
          Pick<CapabilityDescriptor, 'supportedStandings'>
        >();
        for (const entry of config.getOptionalConfigArray(
          'aiCrewSuite.capabilityCatalog',
        ) ?? []) {
          const capabilityId = entry.getString('capabilityId');
          const supportedStandings = entry.getStringArray('supportedStandings');
          const parsedStandings: StandingMode[] = [];
          for (const standing of supportedStandings) {
            if (
              standing !== 'user' &&
              standing !== 'service' &&
              standing !== 'service+actor'
            ) {
              throw new Error(`Invalid capability standing for ${capabilityId}`);
            }
            parsedStandings.push(standing);
          }
          if (
            !capabilityId.trim() ||
            parsedStandings.length === 0 ||
            capabilityDescriptors.has(capabilityId)
          ) {
            throw new Error(`Invalid capability catalog entry: ${capabilityId}`);
          }
          capabilityDescriptors.set(capabilityId, {
            supportedStandings: Object.freeze(parsedStandings),
          });
        }
        const capabilityCatalog = {
          get: (capabilityId: string) => capabilityDescriptors.get(capabilityId),
        };

        const publicRouter = createPublicRouter({
          runStore,
          revisionStore,
          temporal,
          artifactSink,
          connectionLookup,
          capabilityCatalog,
          finOpsSummary: async (tenantRef, logicalRunId) =>
            await finOpsStore.getUsageSummary(tenantRef, logicalRunId),
          resolveIngress: async (req: express.Request) => {
            let credentials: Awaited<ReturnType<typeof httpAuth.credentials>>;
            try {
              credentials = await httpAuth.credentials(req, {
                allow: ['user'],
              } as never);
            } catch {
              throw new Error('AUTHENTICATION_REQUIRED');
            }
            const principal = 'principal' in credentials
              ? credentials.principal as { userEntityRef?: string }
              : undefined;
            return resolveIngress(
              {
                principal: principal?.userEntityRef
                  ? { type: 'user', userEntityRef: principal.userEntityRef }
                  : undefined,
                token: 'token' in credentials ? String(credentials.token) : undefined,
              },
              tenantResolver,
            );
          },
        });

        const internalRouter = createInternalRouter({
          revisionStore,
          runStore,
          verifyServiceAuth: createInternalServiceVerifier({
            token: internalServiceToken,
            tenantRef: tenantId,
            auditSink,
          }),
          authorizeReauth: async (input, req) => {
            const credentials = await httpAuth.credentials(req, {
              allow: ['service'],
            } as never);
            const [decision] = await permissions.authorize(
              [{
                permission: {
                  name: input.standing === 'service'
                    ? 'ai-crew-suite.run.reauth.service'
                    : 'ai-crew-suite.run.reauth.named-user',
                  type: 'basic',
                  attributes: { action: 'update' },
                },
              }],
              { credentials },
            );
            return decision?.result === 'ALLOW';
          },
        });

        httpRouter.addAuthPolicy({ path: '/internal/v1', allow: 'unauthenticated' });
        httpRouter.use(internalRouter);
        httpRouter.use(publicRouter);
        logger.info('AI Crew Suite client-only control plane initialized');
      },
    });
  },
});
