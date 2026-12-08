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
import { describe, expect, it } from 'vitest';
import {
  assertApprovalDecisionBinding,
  assertCredentialFreePayload,
  assertValidCredentialIntent,
  createSecretEnvelope,
  createTenantRef,
  validateCredentialIntent,
  verifyApprovalDecisionBinding,
} from '../index.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  CredentialIntent,
  PrincipalRef,
} from '../index.js';

const tenantRef = createTenantRef('tenant-a');
const principal: PrincipalRef = { kind: 'user', entityRef: 'user:default/alice' };

function credentialIntent(
  overrides: Partial<CredentialIntent> = {},
): CredentialIntent {
  return {
    runId: 'run-1',
    operationKey: 'step-1',
    attempt: 1,
    tenantRef,
    principal,
    capabilityId: 'scm:open-pr',
    standing: 'user',
    connectionId: 'connection-1',
    destination: {
      providerInstanceId: 'github-enterprise',
      origin: 'https://github.example.com',
    },
    requiredPermissions: ['pull_request:write'],
    ...overrides,
  };
}

describe('L0.4 identity and credential contracts', () => {
  it('requires a non-empty tenant reference', () => {
    expect(() => createTenantRef('')).toThrow(/non-empty/);
    expect(() => createTenantRef('   ')).toThrow(/non-empty/);
  });

  it('rejects credential shapes in workflow payloads and signals', () => {
    expect(() => assertCredentialFreePayload({ question: 'hello' })).not.toThrow();
    expect(() =>
      assertCredentialFreePayload({ accessToken: 'ghp_abcdefghijklmnop' }),
    ).toThrow(/Credential material/);
    expect(() =>
      assertCredentialFreePayload({ nested: { authorization: 'Bearer abc' } }),
    ).toThrow(/Credential material/);
  });

  it('rejects secret envelopes in workflow state', () => {
    const envelope = createSecretEnvelope(
      'secret-1',
      'https://github.example.com',
      new Date('2030-01-01T00:00:00Z'),
    );
    expect(() =>
      assertCredentialFreePayload({ checkpoint: envelope }),
    ).toThrow(/Credential material/);
  });

  it('validates user standing, provider binding, and destination origin', () => {
    expect(
      validateCredentialIntent(
        credentialIntent({ connectionId: undefined }),
      ).join(' '),
    ).toContain('connectionId');
    expect(() =>
      assertValidCredentialIntent(credentialIntent(), {
        boundProviderInstanceId: 'other-provider',
      }),
    ).toThrow(/providerInstanceId mismatch/);
    expect(() =>
      assertValidCredentialIntent(credentialIntent(), {
        boundOrigin: 'https://github.other.example',
      }),
    ).toThrow(/origin mismatch/);
  });

  it('redacts secret envelopes for JSON and string rendering', () => {
    const envelope = createSecretEnvelope(
      'secret-1',
      'https://github.example.com',
      new Date('2030-01-01T00:00:00Z'),
    );
    expect(JSON.stringify(envelope)).not.toContain('ghp_');
    expect(String(envelope)).toContain('[REDACTED');
  });
});

describe('L0.4 approval CAS contracts', () => {
  const request: ApprovalRequest = {
    approvalId: 'approval-1',
    tenantId: tenantRef as string,
    runId: 'run-1',
    checkpointId: 'checkpoint-1',
    attempt: 1,
    requesterPrincipalId: 'user:default/alice',
    capabilityId: 'scm:open-pr',
    capabilityVersion: '1',
    payloadDigest: 'sha256:approved',
    connectorRevisionDigest: 'sha256:connector',
    dryRunUnavailable: false,
    approvals: [{
      approverGroupRef: 'team:default/platform',
      minApprovals: 1,
      separationOfDuties: true,
    }],
    expiresAt: '2030-01-01T00:00:00Z',
    status: 'pending',
    version: 3,
  };

  const decision: ApprovalDecision = {
    approvalId: 'approval-1',
    tenantId: tenantRef as string,
    runId: 'run-1',
    checkpointId: 'checkpoint-1',
    attempt: 1,
    payloadDigest: 'sha256:approved',
    connectorRevisionDigest: 'sha256:connector',
    outcome: 'approve',
    approverPrincipalId: 'user:default/bob',
    decidedAt: '2026-12-08T12:00:00Z',
    expectedVersion: 3,
  };

  it('accepts matching CAS digest bindings', () => {
    expect(verifyApprovalDecisionBinding(request, decision)).toBe(true);
    expect(() =>
      assertApprovalDecisionBinding(request, decision),
    ).not.toThrow();
  });

  it('detects approval payload, checkpoint, or revision mismatches', () => {
    expect(
      verifyApprovalDecisionBinding(request, {
        ...decision,
        payloadDigest: 'sha256:changed',
      }),
    ).toBe(false);
    expect(
      verifyApprovalDecisionBinding(request, {
        ...decision,
        checkpointId: 'checkpoint-2',
      }),
    ).toBe(false);
    expect(() =>
      assertApprovalDecisionBinding(request, {
        ...decision,
        expectedVersion: 2,
      }),
    ).toThrow(/APPROVAL_CAS_DIGEST_MISMATCH/);
  });
});
