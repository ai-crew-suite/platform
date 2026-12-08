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
import { proxyActivities } from '@temporalio/workflow';
import type { DefinitionManifest, DefinitionRef, RunIdentity } from '@ai-crew-suite/workflow-core';

/** Workflow input containing only serializable, secret-free data. */
export interface ExecuteGraphWorkflowInput {
  readonly runId: string;
  readonly identity: RunIdentity;
  readonly definitionRef: DefinitionRef;
  readonly args: readonly unknown[];
  readonly manifests?: readonly DefinitionManifest[];
}

export interface ExecuteStepActivityInput {
  readonly definitionRef: DefinitionRef;
  readonly handlersDigest: string;
  readonly nodeId: string;
  readonly operationRef: string;
  readonly identity: RunIdentity;
  readonly args: unknown;
}

const activities = proxyActivities<{ executeStepActivity(input: ExecuteStepActivityInput): Promise<unknown> }>({
  startToCloseTimeout: '30 seconds',
});

const bundledManifests = new Map<string, DefinitionManifest>();

/** Registers data-only manifests in the workflow bundle; never performs I/O. */
export function registerWorkflowManifest(manifest: DefinitionManifest): void {
  bundledManifests.set(
    `${manifest.definitionId}:${manifest.manifestDigest}:${manifest.handlersDigest}`,
    manifest,
  );
}

/** Deterministic graph interpreter workflow entrypoint. */
export async function executeGraphWorkflow(input: ExecuteGraphWorkflowInput): Promise<unknown> {
  const key = `${input.definitionRef.definitionId}:${input.definitionRef.manifestDigest}:${input.definitionRef.handlersDigest}`;
  const manifest = bundledManifests.get(key) ?? input.manifests?.find(candidate =>
    candidate.definitionId === input.definitionRef.definitionId &&
    candidate.manifestDigest === input.definitionRef.manifestDigest &&
    candidate.handlersDigest === input.definitionRef.handlersDigest,
  );
  if (!manifest) {
    throw new Error('REVISION_UNAVAILABLE');
  }
  let current = manifest.graphIR.entryNodeId;
  let state: unknown = input.args;
  let visited = 0;
  while (current) {
    if (++visited > manifest.graphIR.nodes.length + 1) {
      throw new Error('Graph execution exceeded bounded node count');
    }
    const node = manifest.graphIR.nodes.find(candidate => candidate.id === current);
    if (!node) {
      throw new Error('REVISION_UNAVAILABLE');
    }
    if (node.type === 'step') {
      state = await activities.executeStepActivity({
        definitionRef: input.definitionRef,
        handlersDigest: input.definitionRef.handlersDigest,
        nodeId: node.id,
        operationRef: `${input.runId}:${node.id}`,
        identity: input.identity,
        args: state,
      });
    }
    const next = manifest.graphIR.edges.find(edge =>
      edge.sourceNodeId === current &&
      (edge.kind === undefined || edge.kind === 'next'),
    );
    if (!next) break;
    current = next.targetNodeId;
  }
  return state;
}
