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
import { createFrontendPlugin, PageBlueprint } from '@backstage/frontend-plugin-api';
import React from 'react';

export {
  PlatformClient,
  PlatformApiError,
  createPlatformRunEvidenceReader,
} from './api/platform-client.js';
export type {
  PlatformClientDependencies,
  PlatformRunEvidenceReader,
  RunAdmissionResponse,
  RunPage,
  RunSnapshot,
} from './api/platform-client.js';
export { RunInspector } from './components/RunInspector.js';
export type { RunInspectorProps, RunInspectorState } from './components/RunInspector.js';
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
} from './components/ControlSurfaces.js';
export type {
  SchemaLaunchFormProps,
  InteractionCardProps,
  RunsListProps,
  UsageSummaryProps,
  FleetHealthProps,
} from './components/ControlSurfaces.js';

export default createFrontendPlugin({
  pluginId: 'platform',
  extensions: [
    PageBlueprint.make({
      name: 'run-inspector',
      params: {
        path: '/platform/runs',
        loader: async () =>
          React.createElement(
            'section',
            null,
            React.createElement('h1', null, 'Run Inspector'),
            React.createElement('p', null, 'Select a run to inspect persisted execution events.'),
          ),
      },
    }),
  ],
});
