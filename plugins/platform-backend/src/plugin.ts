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
import { randomUUID } from 'node:crypto';
import type express from 'express';
import {
  coreServices,
  createBackendPlugin,
  createExtensionPoint,
} from '@backstage/backend-plugin-api';
import {
  createAuditLogEntry,
  createTenantRef,
  PlatformError,
  RedactionEngine,
} from '@ai-crew-suite/workflow-core';
import type {
  AuditLogSink,
  CapabilityDescriptor,
  PrincipalRef,
  StandingMode,
  RunStore,
  RevisionCatalogStore,
  SessionStore,
  ArtifactSink,
  TenantResolver,
  VerifiedCaller,
} from '@ai-crew-suite/workflow-core';
import {
  ConnectionBindingClient,
  ConnectionManagementClient,
  HttpTokenBrokerClient,
  OAuthCallbackExchangeClient,
  externalBrokerBundleMetadata,
  type ExternalBrokerBundleV1,
  validateExternalBrokerBundle,
} from '@ai-crew-suite/token-broker-client';
import {
  PostgresApprovalStore,
  PostgresAuditLogSink,
  PostgresArtifactSink,
  PostgresControlPlaneStore,
  PostgresFinOpsLedgerStore,
  PostgresOAuthConsentFlowStore,
  PostgresRevisionCatalogStore,
  PostgresRunStore,
  PostgresRunSourceProvenanceStore,
  PostgresSessionStore,
  EnvironmentArtifactEncryptionKeyProvider,
  PersistenceBootRegistry,
  createDefaultUpcasterRegistry,
} from '@ai-crew-suite/storage-postgres';
import { GovernedMemoryStore } from '@ai-crew-suite/memory-manager';
import {
  TemporalRunGateway,
} from '@ai-crew-suite/temporal-adapter/client';
import { validateTemporalConnectionConfig } from '@ai-crew-suite/temporal-adapter';
import {
  classifyHttpAuthFailure,
  createInternalServiceVerifier,
  resolveIngress,
  validateIngressBindings,
  validateInternalServiceToken,
  type ResolvedIngress,
} from './auth/ingress.js';
import { createTokenBrokerConnectionLookup } from './auth/connection-bindings.js';
import { parseTokenBrokerClientConfig } from './token-broker-config.js';
import { createPublicRouter } from './routes/public-routes.js';
import { createInternalRouter } from './routes/internal-routes.js';
import type { ControlPlanePermission } from './permissions.js';
import { verifyHmacWebhook } from './auth/webhook.js';
import {
  RateLimiter,
  readRateLimitConfig,
} from './auth/rate-limit.js';
import { verifyPlatformBackendDatabasePrivileges } from './database-privileges.js';
import { createConnectionsRouter } from './routes/connections-routes.js';
import {
  createOAuthVerifierCustody,
  parseOAuthVerifierCustodyKey,
  type OAuthVerifierCustody,
} from './oauth/oauth-verifier-custody.js';
import {
  createOAuthCallbackResume,
  type OAuthCallbackResume,
} from './oauth/oauth-callback-resume.js';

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

/** Version-one extension used by one registered external broker bundle. */
export interface TokenBrokerClientExtensionPoint {
  readonly setClient: (bundle: ExternalBrokerBundleV1) => void;
}

/** Registers the external token broker client extension point. */
export const tokenBrokerClientExtensionPoint =
  createExtensionPoint<TokenBrokerClientExtensionPoint>({
    id: 'ai-crew-suite.token-broker-client',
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
  pluginId: 'ai-crew-suite',
  register(env) {
    let externalBundle: ExternalBrokerBundleV1 | undefined;
    env.registerExtensionPoint(tokenBrokerClientExtensionPoint, {
      setClient(bundle) {
        if (externalBundle) {
          throw new Error('Token broker client extension accepts one bundle only');
        }
        const metadataResult = externalBrokerBundleMetadata(bundle);
        if (metadataResult.status !== 'registered') {
          throw new Error(metadataResult.code);
        }
        const validation = validateExternalBrokerBundle(
          bundle,
          metadataResult.metadata.externalProvider,
        );
        if (validation.status !== 'valid') {
          throw new Error(validation.code);
        }
        externalBundle = bundle;
      },
    });
    env.registerInit({
      deps: {
        httpRouter: coreServices.httpRouter,
        httpAuth: coreServices.httpAuth,
        permissions: coreServices.permissions,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        lifecycle: coreServices.lifecycle,
      },
      async init({
        httpRouter,
        httpAuth,
        permissions,
        config,
        logger,
        lifecycle,
      }) {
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
        const rateLimitConfig = readRateLimitConfig(config);
        const brokerRuntime = parseTokenBrokerClientConfig(config);
        if (
          externalBundle &&
          brokerRuntime?.mode !== 'external-broker'
        ) {
          throw new Error(
            'EXTERNAL_BROKER_FALLBACK_PROHIBITED: registered external bundle requires external-broker configuration',
          );
        }
        let externalValidation:
          | ReturnType<typeof validateExternalBrokerBundle>
          | undefined;
        if (brokerRuntime?.mode === 'external-broker') {
          const registeredBundle = externalBundle;
          if (!registeredBundle) {
            throw new Error(
              'EXTERNAL_BROKER_FALLBACK_PROHIBITED: external-broker requires a registered client bundle',
            );
          }
          externalValidation = validateExternalBrokerBundle(
            registeredBundle,
            brokerRuntime.externalProvider ?? '',
          );
        }
        if (externalValidation?.status === 'invalid') {
          throw new Error(externalValidation.code);
        }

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
        await verifyPlatformBackendDatabasePrivileges(pool);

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
        const approvalStore = new PostgresApprovalStore(pool);
        const controlPlaneStore = new PostgresControlPlaneStore(pool);
        const sourceProvenance = new PostgresRunSourceProvenanceStore(pool);
        const memoryRedaction = new RedactionEngine();
        const memory = new GovernedMemoryStore(
          pool,
          memoryRedaction,
        );
        const persistenceBoot = new PersistenceBootRegistry(
          pool,
          createDefaultUpcasterRegistry(),
        );
        persistenceBoot.register('RunStore', runStore);
        persistenceBoot.register('SessionStore', sessionStore);
        persistenceBoot.register('ArtifactSink', artifactSink);
        persistenceBoot.register('AuditLogSink', auditSink);
        await persistenceBoot.boot();
        await controlPlaneStore.probe();
        const temporal = await TemporalRunGateway.create(validated, runStore);
        lifecycle.addShutdownHook(async () => temporal.close());
        let selectedBundle: ExternalBrokerBundleV1 | undefined;
        let callbackExchange: OAuthCallbackExchangeClient | undefined;
        let verifierCustody: OAuthVerifierCustody | undefined;
        let callbackResume: OAuthCallbackResume | undefined;
        if (brokerRuntime?.mode === 'kms-envelope-custody') {
          const clientConfig = {
            baseUrl: brokerRuntime.baseUrl ?? '',
            internalServiceToken: brokerRuntime.internalServiceToken ?? '',
            allowInsecureHttpInDev: true,
          };
          const acquire = new HttpTokenBrokerClient(clientConfig);
          selectedBundle = {
            protocolVersion: 1,
            acquire,
            binding: new ConnectionBindingClient(clientConfig),
            management: new ConnectionManagementClient(clientConfig),
          };
          callbackExchange = new OAuthCallbackExchangeClient(clientConfig);
          const verifierKey = parseOAuthVerifierCustodyKey(
            process.env['AI_CREW_SUITE_OAUTH_VERIFIER_KEY'],
          );
          verifierCustody = createOAuthVerifierCustody(verifierKey);
          callbackResume = createOAuthCallbackResume(verifierKey);
        } else if (brokerRuntime?.mode === 'external-broker') {
          selectedBundle = externalBundle;
        }
        if (externalValidation?.status === 'valid') {
          const diagnostic = externalValidation.diagnostic;
          logger.info('External token broker adapter initialized', {
            diagnosticCode: diagnostic.code,
            mode: diagnostic.mode,
            externalProvider: diagnostic.externalProvider,
            implementationPackage: diagnostic.implementationPackage,
            implementationVersion: diagnostic.implementationVersion,
            protocolCompatibility: diagnostic.protocolCompatibility,
            workloadIdentity: {
              kind: diagnostic.workloadIdentity.kind,
              assumptions: diagnostic.workloadIdentity.assumptions,
            },
            consent: diagnostic.consent,
            fallbackState: diagnostic.fallbackState,
            optionalCapabilities: {
              binding: diagnostic.optionalCapabilities.binding,
              management: diagnostic.optionalCapabilities.management,
              consent: diagnostic.optionalCapabilities.consent,
            },
          });
        }
        const connectionLookup = selectedBundle?.binding
          ? createTokenBrokerConnectionLookup(selectedBundle.binding)
          : undefined;
        const capabilityDescriptors: Array<{
          readonly capabilityId: string;
        } & Pick<CapabilityDescriptor, 'supportedStandings'>> = [];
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
            capabilityDescriptors.some(
              descriptor => descriptor.capabilityId === capabilityId,
            )
          ) {
            throw new Error(`Invalid capability catalog entry: ${capabilityId}`);
          }
          capabilityDescriptors.push({
            capabilityId,
            supportedStandings: Object.freeze(parsedStandings),
          });
        }
        const capabilityCatalog = {
          get: (capabilityId: string) => capabilityDescriptors.find(
            descriptor => descriptor.capabilityId === capabilityId,
          ),
        };
        const webhookBindings = (config.getOptionalConfigArray(
          'aiCrewSuite.webhooks.adapters',
        ) ?? []).map(entry => {
          const secret = entry.getString('secret');
          if (Buffer.byteLength(secret, 'utf8') < 32) {
            throw new Error('Webhook HMAC secrets must contain at least 32 bytes');
          }
          return Object.freeze({
            adapter: entry.getString('adapter'),
            principalId: entry.getString('principalId'),
            secret,
          });
        });
        if (
          new Set(webhookBindings.map(binding => binding.adapter)).size !==
          webhookBindings.length
        ) {
          throw new Error('Webhook adapter bindings must be unique');
        }
        const trustedProxyIps =
          config.getOptionalStringArray('aiCrewSuite.trustedProxyIps') ?? [];
        const authorize = async (
          req: express.Request,
          permission: ControlPlanePermission,
        ): Promise<void> => {
          let credentials: Awaited<ReturnType<typeof httpAuth.credentials>>;
          try {
            credentials = await httpAuth.credentials(req, {
              allow: ['user', 'service'],
            });
          } catch (error) {
            const ingressFailure = classifyHttpAuthFailure(error);
            throw new PlatformError(
              ingressFailure.status === 503 ? 'UPSTREAM_UNAVAILABLE' : 'UNAUTHORIZED',
            );
          }
          try {
            const [decision] = await permissions.authorize(
              [{
                permission: {
                  name: permission,
                  type: 'basic',
                  attributes: {
                    action: req.method === 'GET'
                      ? 'read'
                      : req.method === 'DELETE'
                        ? 'delete'
                        : req.method === 'PATCH' || req.method === 'PUT'
                          ? 'update'
                          : 'create',
                  },
                },
              }],
              { credentials },
            );
            if (decision?.result !== 'ALLOW') {
              throw new PlatformError('FORBIDDEN');
            }
          } catch (error) {
            if (error instanceof PlatformError) throw error;
            throw new PlatformError('UPSTREAM_UNAVAILABLE');
          }
        };

        const rateLimiter = rateLimitConfig.enabled
          ? new RateLimiter(rateLimitConfig)
          : undefined;
        if (rateLimiter) {
          lifecycle.addShutdownHook(() => {
            rateLimiter.dispose();
          });
        }
        const consentStore =
          brokerRuntime?.mode === 'kms-envelope-custody'
            ? new PostgresOAuthConsentFlowStore(pool, {
                lockTimeoutMs: 5_000,
                statementTimeoutMs: 15_000,
              })
            : undefined;
        const resolveVerifiedIngress = async (
          req: express.Request,
        ): Promise<ResolvedIngress> => {
          let credentials: Awaited<ReturnType<typeof httpAuth.credentials>>;
          try {
            credentials = await httpAuth.credentials(req, {
              allow: ['user', 'service'],
            });
          } catch (error) {
            throw classifyHttpAuthFailure(error);
          }
          const principalValue = 'principal' in credentials
            ? credentials.principal
            : undefined;
          const principal = typeof principalValue === 'object' &&
            principalValue !== null
            ? principalValue
            : undefined;
          const principalType = principal && 'type' in principal &&
            typeof principal.type === 'string'
            ? principal.type
            : undefined;
          const userEntityRef = principal && 'userEntityRef' in principal &&
            typeof principal.userEntityRef === 'string'
            ? principal.userEntityRef
            : undefined;
          const subject = principal && 'subject' in principal &&
            typeof principal.subject === 'string'
            ? principal.subject
            : undefined;
          return resolveIngress(
            {
              principal: userEntityRef
                ? { type: 'user', userEntityRef }
                : undefined,
              token: 'token' in credentials ? String(credentials.token) : undefined,
            },
            tenantResolver,
            {
              ...(principalType === 'service' && subject
                ? { servicePrincipalId: subject }
                : {}),
            },
          );
        };
        const auditAction = async (
          ingress: ResolvedIngress,
          eventType: string,
          payload: Readonly<Record<string, unknown>>,
        ): Promise<void> => {
          const actor: PrincipalRef = ingress.principalRef.kind === 'user'
            ? { kind: 'user', entityRef: ingress.principalRef.entityRef }
            : {
                kind: 'service',
                servicePrincipalId: ingress.principalRef.servicePrincipalId,
              };
          await auditSink.append(createAuditLogEntry({
            tenantRef: ingress.tenantRef,
            eventId: randomUUID(),
            eventType,
            occurredAt: new Date().toISOString(),
            actor,
            payload,
          }));
        };
        const publicRouter = createPublicRouter({
          runStore,
          sessionStore,
          revisionStore,
          temporal,
          artifactSink,
          controlPlaneStore,
          sourceProvenance,
          approvalStore,
          memory,
          authorize,
          probeDatabase: async () => {
            await pool.query('SELECT 1');
            await persistenceBoot.boot();
            await controlPlaneStore.probe();
          },
          trustedProxyIps,
          rateLimiter,
          listRuns: async (tenantRef, principalRef, limit) =>
            runStore.listRuns(tenantRef, principalRef, limit),
          connectionLookup,
          capabilityCatalog,
          finOpsSummary: async (tenantRef, logicalRunId) =>
            await finOpsStore.getUsageSummary(tenantRef, logicalRunId),
          resolveIngress: resolveVerifiedIngress,
          verifyWebhook: async (req, adapter) => {
            const binding = webhookBindings.find(value => value.adapter === adapter);
            return verifyHmacWebhook(req, binding);
          },
          auditAction,
          sessionSummarizer: {
            summarize: async input => {
              const content = input.transcript
                .map(entry => memoryRedaction.redact(entry.payload).value)
                .map(value => JSON.stringify(value))
                .join('\n')
                .slice(0, 64 * 1024);
              return {
                status: 'completed',
                text: `Session checkpoint through event ${
                  input.coveredThroughEventSeq
                } with ${input.transcript.length} transcript entries:\n${content}`,
              };
            },
          },
          suggestionProvider: {
            budgetAvailable: async input => {
              const summary = await finOpsStore.getUsageSummary(
                input.tenantId,
                input.runId,
              );
              return !summary.unknownUsage.present;
            },
            suggest: async input => [{
              id: `summarize:${input.runId}`,
              kind: 'follow-up',
              prompt: 'Summarize the run outcome and cite only included sources.',
            }],
          },
          logger,
          voiceControl:
            config.getOptionalBoolean('aiCrewSuite.voice.controlEnabled') === true
              ? temporal
              : undefined,
        });
        const connectionsRouter = brokerRuntime
          ? createConnectionsRouter({
              config: {
                mode: brokerRuntime.mode,
                providerInstances: brokerRuntime.providerInstances,
                allowedPostConnectOrigins:
                  brokerRuntime.allowedPostConnectOrigins,
                allowLoopbackPostConnectRedirect:
                  brokerRuntime.allowLoopbackPostConnectRedirect,
                maxPendingConsentsPerPrincipal:
                  brokerRuntime.maxPendingConsentsPerPrincipal,
                ...(brokerRuntime.externalProvider === undefined
                  ? {}
                  : { externalProvider: brokerRuntime.externalProvider }),
              },
              resolveIngress: resolveVerifiedIngress,
              authorize,
              ...(consentStore === undefined ? {} : { consentStore }),
              verifierCustody,
              callbackResume,
              management: selectedBundle?.management,
              callbackExchange,
              externalBundle:
                brokerRuntime.mode === 'external-broker'
                  ? selectedBundle
                  : undefined,
              rateLimiter,
              getRun: (tenantRef, runId) =>
                runStore.getRun(tenantRef, runId),
              temporal,
              auditAction,
              logger,
            })
          : undefined;

        const internalRouter = createInternalRouter({
          revisionStore,
          runStore,
          logger,
          tenantRef: tenantId,
          verifyServiceAuth: createInternalServiceVerifier({
            token: internalServiceToken,
            tenantRef: tenantId,
            auditSink,
          }),
          authorizeReauth: async (input, req) => {
            const credentials = await httpAuth.credentials(req, {
              allow: ['service'],
            });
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
        if (connectionsRouter) httpRouter.use(connectionsRouter);
        httpRouter.use(publicRouter);
        logger.info('AI Crew Suite client-only control plane initialized');
      },
    });
  },
});
