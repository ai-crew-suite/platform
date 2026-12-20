/**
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
import type { RunIdentity } from '@ai-crew-suite/workflow-core';
import { standingKind } from '@ai-crew-suite/workflow-core';

/** Reauthentication result returned by both authoritative verification services. */
export type ReauthVerificationOutcome =
  | 'verified'
  | 'account_mismatch'
  | 'not_completed'
  | 'access_revoked';

/** Serializable input for the resume-time reauthentication check. */
export interface VerifyReauthActivityInput {
  readonly runId: string;
  readonly identity: RunIdentity;
  readonly connectionId: string;
  readonly consentRef: string;
  readonly expectedConnectionId: string;
}

/** Configuration for the worker's broker and Backstage verification calls. */
export interface ReauthVerificationActivityOptions {
  /**
   * Direct broker URL retained for P1 startup compatibility.
   * @deprecated Remove in P11 when every worker caller injects verifyBroker.
   */
  readonly tokenBrokerVerificationUrl?: string;
  readonly authorizationEvaluateUrl: string;
  readonly internalServiceToken: string;
  readonly tokenBrokerInternalServiceToken?: string;
  readonly fetchImpl?: typeof fetch;
  readonly verifyBroker?: (
    input: {
      readonly runId: string;
      readonly tenantRef: RunIdentity['tenantRef'];
      readonly principal: RunIdentity['initiator'];
      readonly connectionId: string;
      readonly consentRef: string;
      readonly providerInstanceId: string;
    },
  ) => Promise<{ readonly outcome: ReauthVerificationOutcome }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOutcome(value: unknown): value is ReauthVerificationOutcome {
  return value === 'verified' ||
    value === 'account_mismatch' ||
    value === 'not_completed' ||
    value === 'access_revoked';
}

function principalId(identity: RunIdentity): string {
  return identity.initiator.kind === 'user'
    ? `user:${identity.initiator.entityRef}`
    : `service:${identity.initiator.servicePrincipalId}`;
}

/** Creates the production Activity that requires both broker and Backstage approval. */
export function createReauthVerificationActivity(
  options: ReauthVerificationActivityOptions,
): (input: VerifyReauthActivityInput) => Promise<{ readonly outcome: ReauthVerificationOutcome }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  return async input => {
    if (
      input.connectionId !== input.expectedConnectionId ||
      input.runId.trim().length === 0 ||
      input.consentRef.trim().length === 0
    ) {
      return { outcome: 'not_completed' };
    }

    const binding = input.identity.connectionBindings.find(candidate =>
      candidate.connectionId === input.expectedConnectionId,
    );
    if (
      !binding ||
      !binding.providerInstanceId ||
      binding.providerInstanceId.trim().length === 0
    ) {
      return { outcome: 'not_completed' };
    }

    const headers = (token: string) => ({
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-ai-crew-service-token': token,
    });
    let brokerOutcome: ReauthVerificationOutcome;
    if (options.verifyBroker) {
      brokerOutcome = (await options.verifyBroker({
        runId: input.runId,
        tenantRef: input.identity.tenantRef,
        principal: input.identity.initiator,
        connectionId: input.connectionId,
        consentRef: input.consentRef,
        providerInstanceId: binding.providerInstanceId,
      })).outcome;
    } else {
      if (!options.tokenBrokerVerificationUrl) {
        return { outcome: 'not_completed' };
      }
      const brokerResponse = await fetchImpl(
        options.tokenBrokerVerificationUrl,
        {
          method: 'POST',
          headers: headers(
            options.tokenBrokerInternalServiceToken ?? options.internalServiceToken,
          ),
          redirect: 'error',
          body: JSON.stringify({
            runId: input.runId,
            tenantRef: input.identity.tenantRef,
            principal: input.identity.initiator,
            connectionId: input.connectionId,
            consentRef: input.consentRef,
            providerInstanceId: binding.providerInstanceId,
          }),
        },
      );
      if (brokerResponse.status === 403) return { outcome: 'access_revoked' };
      if (!brokerResponse.ok) return { outcome: 'not_completed' };

      let brokerResult: unknown;
      try {
        brokerResult = await brokerResponse.json();
      } catch {
        return { outcome: 'not_completed' };
      }
      if (!isRecord(brokerResult) || !isOutcome(brokerResult['outcome'])) {
        return { outcome: 'not_completed' };
      }
      brokerOutcome = brokerResult['outcome'];
    }
    if (brokerOutcome !== 'verified') {
      return { outcome: brokerOutcome };
    }

    const principal = principalId(input.identity);
    const permissionResponse = await fetchImpl(options.authorizationEvaluateUrl, {
      method: 'POST',
      headers: headers(options.internalServiceToken),
      redirect: 'error',
      body: JSON.stringify({
        tenantId: input.identity.tenantRef,
        runId: input.runId,
        action: 'reauth.resume',
        principalId: principal,
        principalType: input.identity.initiator.kind,
        standing: standingKind(binding.standing) === 'user' ? 'named-user' : 'service',
        connectionId: input.connectionId,
      }),
    });
    if (permissionResponse.status === 401 || permissionResponse.status === 403) {
      return { outcome: 'access_revoked' };
    }
    if (!permissionResponse.ok) return { outcome: 'not_completed' };

    let permissionResult: unknown;
    try {
      permissionResult = await permissionResponse.json();
    } catch {
      return { outcome: 'not_completed' };
    }
    return isRecord(permissionResult) && permissionResult['authorized'] === true
      ? { outcome: 'verified' }
      : { outcome: 'access_revoked' };
  };
}
