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
  ApiBlueprint,
  createApiFactory,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
  PageBlueprint,
} from '@backstage/frontend-plugin-api';
import { EntityContentBlueprint } from '@backstage/plugin-catalog-react/alpha';
import React from 'react';
import { platformApiRef } from './api/platform-api.js';
import { PlatformClient } from './api/platform-client.js';
import { PlatformPluginPage } from './components/PlatformPage.js';
import { EntityAiWorkflowsContent } from './components/EntityAiWorkflowsContent.js';
import { ConnectedAccountsPluginPage } from './components/ConnectionsPage.js';

export {
  PlatformClient,
  PlatformApiError,
  createPlatformRunEvidenceReader,
  parsePlatformErrorEnvelope,
} from './api/platform-client.js';
export type {
  CapabilityPreflightResult,
  ConnectionBrokerCapability,
  ConnectionBrokerStatus,
  ConnectionListResponse,
  ConnectionProviderOption,
  ConnectionSummary,
  ContextProvenanceProjection,
  FollowUpSuggestionResult,
  FollowUpSuggestionsResponse,
  NotificationSummary,
  OpenedNotification,
  PlatformMetadata,
  PlatformClientDependencies,
  PlatformErrorEnvelope,
  PlatformRunEvidenceReader,
  PlatformRunStreamPart,
  ReauthContext,
  ReauthResumeInput,
  ReauthResumeResponse,
  OAuthStartInput,
  OAuthStartResponse,
  RevokeConnectionResponse,
  ResolvedMention,
  RunNotificationDispatch,
  RunSourceClientRecord,
  RunSourcesResponse,
  RunAdmissionResponse,
  RunErrorEvent,
  RunEventStreamOptions,
  RunPage,
  RunResyncEvent,
  RunSnapshot,
  SessionCompactionInput,
  SessionCompactionResponse,
  VoiceControlInput,
  VoiceControlResponse,
  VoiceSessionResponse,
  VoiceStatusResponse,
  WorkflowDiscoveryItem,
} from './api/platform-client.js';
export { isReauthContext } from './api/platform-client.js';
export { platformApiRef } from './api/platform-api.js';
export { RunInspector } from './components/RunInspector.js';
export type {
  RunInspectorProps,
  RunInspectorState,
} from './components/RunInspector.js';
export { CompliancePosture } from './components/CompliancePosture.js';
export type { CompliancePostureProps } from './components/CompliancePosture.js';
export {
  COMPLIANCE_DISCLAIMER,
  COMPLIANCE_POSTURE,
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from './i18n/platform-messages.js';
export type { PlatformMessages } from './i18n/platform-messages.js';
export { TraceLink } from './components/TraceLink.js';
export type { TraceLinkProps } from './components/TraceLink.js';
export { FollowUpSuggestions } from './components/FollowUpSuggestions.js';
export type {
  FollowUpSuggestion,
  FollowUpSuggestionsProps,
} from './components/FollowUpSuggestions.js';
export { VoiceResponse } from './components/VoiceResponse.js';
export type { VoiceResponseProps } from './components/VoiceResponse.js';
export {
  SchemaLaunchForm,
  InteractionCard,
  RunsList,
  UsageSummary,
  FleetHealth,
  ControlSurfaces,
} from './components/ControlSurfaces.js';
export type {
  SchemaLaunchFormProps,
  InteractionCardProps,
  RunsListProps,
  UsageSummaryProps,
  FleetHealthProps,
  PendingInteraction,
  ControlSurfacesProps,
} from './components/ControlSurfaces.js';
export {
  PlatformPage,
  PlatformPluginPage,
} from './components/PlatformPage.js';
export type { PlatformPageProps } from './components/PlatformPage.js';
export {
  ConnectionsPage,
  ConnectedAccountsPluginPage,
} from './components/ConnectionsPage.js';
export type { ConnectionsPageProps } from './components/ConnectionsPage.js';
export { AwaitingReauthBanner } from './components/AwaitingReauthBanner.js';
export type {
  AwaitingReauthBannerProps,
} from './components/AwaitingReauthBanner.js';
export { EntityAiWorkflowsContent } from './components/EntityAiWorkflowsContent.js';
export {
  PromptContextAttachmentBar,
  parsePromptContextMentions,
  promptContextSpecs,
} from './components/PromptContextAttachmentBar.js';
export type {
  PromptContextAttachment,
  PromptContextAttachmentBarProps,
} from './components/PromptContextAttachmentBar.js';

export default createFrontendPlugin({
  pluginId: 'ai-crew-suite',
  extensions: [
    ApiBlueprint.make({
      name: 'api',
      params: defineParams => defineParams(
        createApiFactory({
          api: platformApiRef,
          deps: {
            discoveryApi: discoveryApiRef,
            fetchApi: fetchApiRef,
          },
          factory: deps => new PlatformClient(deps),
        }),
      ),
    }),
    PageBlueprint.make({
      name: 'run-inspector',
      params: {
        path: '/ai-crew-suite/runs',
        loader: async () => React.createElement(PlatformPluginPage),
      },
    }),
    PageBlueprint.make({
      name: 'connected-accounts',
      params: {
        path: '/ai-crew-suite/connections',
        loader: async () => React.createElement(ConnectedAccountsPluginPage),
      },
    }),
    EntityContentBlueprint.make({
      name: 'workflows',
      params: {
        path: '/ai-workflows',
        title: 'AI Workflows',
        loader: async () => React.createElement(EntityAiWorkflowsContent),
      },
    }),
  ],
});
