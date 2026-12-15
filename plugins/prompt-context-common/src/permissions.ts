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
import { createPermission } from '@backstage/plugin-permission-common';

/** Permission required to assemble authorized source projections for a run. */
export const promptContextAssemblePermission = createPermission({
  name: 'ai-crew-suite.prompt-context.assemble',
  attributes: { action: 'create' },
});

/** Permission required to resolve metadata for a Backstage context mention. */
export const promptContextMentionReadPermission = createPermission({
  name: 'ai-crew-suite.prompt-context.mention.read',
  attributes: { action: 'read' },
});

/** All prompt-context permissions shared by browser and server policy code. */
export const PROMPT_CONTEXT_PERMISSIONS = Object.freeze({
  assemble: promptContextAssemblePermission,
  mentionRead: promptContextMentionReadPermission,
});

/** Stable prompt-context permission name. */
export type PromptContextPermission =
  (typeof PROMPT_CONTEXT_PERMISSIONS)[keyof typeof PROMPT_CONTEXT_PERMISSIONS]['name'];
