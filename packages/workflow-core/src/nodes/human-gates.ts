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
import type { JsonSchema } from '../ir/schema.js';

/** Human approval declaration with capability/action digest binding. */
export interface ApprovalGateDeclaration {
  readonly kind: 'approval';
  readonly responseSchema: JsonSchema;
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly actionDigest: string;
  readonly ttlMs: number;
  readonly onModifyRequiresRestage: true;
}

/** Human clarification declaration. */
export interface ClarificationGateDeclaration {
  readonly kind: 'clarification';
  readonly responseSchema: JsonSchema;
  readonly prompt: string;
  readonly ttlMs: number;
}

/** Re-consent suspension declaration. */
export interface ReConsentGateDeclaration {
  readonly kind: 're-consent';
  readonly reason: 'reauth_required' | 'standing_expired';
  readonly ttlMs: number;
  readonly reverifiedTarget: string;
}

/** Declares a durable human gate without authoring callback I/O. */
export function declareHumanGate(
  gate: ApprovalGateDeclaration | ClarificationGateDeclaration | ReConsentGateDeclaration,
): Readonly<typeof gate> {
  if (!Number.isSafeInteger(gate.ttlMs) || gate.ttlMs < 1) {
    throw new RangeError('Human gate TTL must be positive.');
  }
  if (gate.kind === 'approval' &&
    (!/^sha256:[0-9a-f]{64}$/.test(gate.actionDigest) ||
      gate.onModifyRequiresRestage !== true)) {
    throw new TypeError('Approval gate requires a SHA-256 action digest.');
  }
  return Object.freeze(gate);
}
