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
import React from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import { useEntity } from '@backstage/plugin-catalog-react';
import { platformApiRef } from '../api/platform-api.js';
import { PlatformPage } from './PlatformPage.js';

/** Launches AI workflows with the active Catalog entity attached by default. */
export function EntityAiWorkflowsContent(): JSX.Element {
  const client = useApi(platformApiRef);
  const { entity } = useEntity();
  const namespace = entity.metadata.namespace ?? 'default';
  const sourceId =
    `${entity.kind.toLocaleLowerCase()}:${namespace}/${entity.metadata.name}`;
  const initialContextSources = React.useMemo(() => [
    {
      kind: 'catalog' as const,
      sourceId,
      sourceRevision: 'latest',
      required: true,
      maxChars: 16_000,
    },
    {
      kind: 'techdocs' as const,
      sourceId,
      sourceRevision: 'latest',
      required: false,
      maxChars: 16_000,
    },
    {
      kind: 'kubernetes' as const,
      sourceId,
      sourceRevision: 'latest',
      required: false,
      maxChars: 16_000,
    },
  ], [sourceId]);

  return (
    <PlatformPage
      client={client}
      initialContextSources={initialContextSources}
    />
  );
}
