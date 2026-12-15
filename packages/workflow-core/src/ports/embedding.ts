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

/** Immutable provider-neutral identity of an embedding model profile. */
export interface EmbeddingProfile {
  readonly profileId: string;
  readonly modelId: string;
  readonly dimensions: number;
}

/** Governance context attached to one embedding request. */
export interface EmbeddingContext {
  readonly tenantRef?: string;
  readonly runId?: string;
  readonly operationRef?: string;
}

/** Provider-neutral port for generating embedding vectors. */
export interface EmbeddingProvider {
  readonly profile: EmbeddingProfile;

  validateProfile(profile: EmbeddingProfile): void;

  embed(
    texts: readonly string[],
    context?: EmbeddingContext,
  ): Promise<readonly (readonly number[])[]>;
}
