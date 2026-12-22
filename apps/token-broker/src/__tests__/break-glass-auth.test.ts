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
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  BreakGlassApprovalStore,
  BreakGlassApprovalStoreRecord,
} from '@ai-crew-suite/storage-postgres/broker';
import {
  type BreakGlassApprovalVerifier,
  createBreakGlassApprovalVerifier,
  type BreakGlassApprovalArtifact,
} from '../admin-auth.js';
import {
  canonicalAdminActionDigest,
  parseBreakGlassOperationRequest,
} from '../admin-operation.js';

const auditHmac = Object.freeze({
  key: Uint8Array.from({ length: 32 }, () => 7),
  keyVersion: 'p8-test-v1',
});

function verifierHarness(
  approval: BreakGlassApprovalArtifact,
  mutate?: (record: BreakGlassApprovalStoreRecord) =>
    BreakGlassApprovalStoreRecord,
) {
  const artifactText = 'signed-artifact';
  const stored: BreakGlassApprovalStoreRecord = {
    tenantRef: 'tenant-a',
    approvalId: approval.approvalId,
    signedArtifactDigest: createHash('sha256')
      .update(artifactText)
      .digest('hex'),
    issuerKeyVersion: 'issuer-v1',
    operatorHash: '',
    approverOperatorHash: '',
    actionDigest: approval.actionDigest,
    authMethod: approval.authMethod,
    nonce: approval.nonce,
    issuedAtUtc: approval.issuedAtUtc,
    expiresAtUtc: approval.expiresAtUtc,
    revokedAtUtc: null,
    consumedAtUtc: null,
  };
  const store: BreakGlassApprovalStore = {
    lookupFresh: async () => mutate === undefined
      ? stored
      : mutate(stored),
    consume: async () => 'consumed',
  };
  const verifier = createBreakGlassApprovalVerifier({
    auditHmac,
    approvalStore: store,
    signatureVerifier: {
      verify: async () => approval,
    },
    maximumArtifactAgeMs: 300_000,
  });
  return { verifier, artifactText };
}

function artifact(actionDigest = 'a'.repeat(64)):
BreakGlassApprovalArtifact {
  return {
    approvalId: 'approval-1',
    operatorId: 'operator-1',
    approverOperatorId: 'approver-1',
    authMethod: 'mtls',
    actionDigest,
    issuedAtUtc: '2026-01-01T00:00:00.000Z',
    expiresAtUtc: '2026-01-01T00:04:00.000Z',
    nonce: 'nonce-1',
  };
}

function verifyInput(
  approvalArtifact: string,
): Parameters<BreakGlassApprovalVerifier['verify']>[0] {
  return {
    initiator: {
      operatorId: 'operator-1',
      authMethod: 'mtls',
      proofRef: 'proof-1',
    },
    approverOperatorId: 'approver-1',
    approvalArtifact,
    actionDigest: 'a'.repeat(64),
    now: new Date('2026-01-01T00:01:00.000Z'),
    tenantRef: 'tenant-a',
  };
}

describe('break-glass authentication and request evidence', () => {
  it('rejects self approval and action digest mismatch', async () => {
    const harness = verifierHarness(artifact());
    await expect(harness.verifier.verify({
      ...verifyInput(harness.artifactText),
      approverOperatorId: 'operator-1',
    })).rejects.toMatchObject({
      status: 403,
      body: { code: 'BREAK_GLASS_APPROVAL_DENIED' },
    });
    const mismatched = verifyInput(harness.artifactText);
    await expect(harness.verifier.verify({
      ...mismatched,
      actionDigest: 'b'.repeat(64),
    })).rejects.toMatchObject({ status: 403 });
  });

  it('rejects expired, not-yet-valid, revoked, and consumed approval', async () => {
    const expired = artifact();
    const expiryHarness = verifierHarness(expired);
    await expect(expiryHarness.verifier.verify({
      ...verifyInput(expiryHarness.artifactText),
      now: new Date('2026-01-01T00:05:00.000Z'),
    })).rejects.toMatchObject({ status: 403 });
    const futureHarness = verifierHarness({
      ...expired,
      issuedAtUtc: '2026-01-01T00:03:00.000Z',
      expiresAtUtc: '2026-01-01T00:08:00.000Z',
    });
    await expect(futureHarness.verifier.verify(
      verifyInput(futureHarness.artifactText),
    )).rejects.toMatchObject({ status: 403 });
    const revokedHarness = verifierHarness(expired, record => ({
      ...record,
      revokedAtUtc: '2026-01-01T00:00:30.000Z',
    }));
    await expect(revokedHarness.verifier.verify(
      verifyInput(revokedHarness.artifactText),
    )).rejects.toMatchObject({ status: 403 });
    const consumedHarness = verifierHarness(expired, record => ({
      ...record,
      consumedAtUtc: '2026-01-01T00:00:30.000Z',
    }));
    await expect(consumedHarness.verifier.verify(
      verifyInput(consumedHarness.artifactText),
    )).rejects.toMatchObject({ status: 403 });
  });

  it('rejects caller identity and invalid reason or ticket boundaries', () => {
    const base = {
      tenantRef: 'tenant-a',
      connectionId: 'connection-1',
      reason: 'Investigate duplicate',
      ticketRef: 'INC-1',
      approverOperatorId: 'approver-1',
      approvalArtifact: 'artifact',
    };
    expect(() => parseBreakGlassOperationRequest(
      { ...base, operatorId: 'operator-1' },
      /^INC-\d+$/u,
      'credentials.revoke',
    )).toThrow();
    expect(() => parseBreakGlassOperationRequest(
      { ...base, reason: '😀'.repeat(513) },
      /^INC-\d+$/u,
      'credentials.revoke',
    )).toThrow();
    expect(() => parseBreakGlassOperationRequest(
      { ...base, ticketRef: 'NOPE' },
      /^INC-\d+$/u,
      'credentials.revoke',
    )).toThrow();
    expect(canonicalAdminActionDigest({
      operation: 'credentials.revoke',
      approvalArtifact: 'secret',
      tenantRef: 'tenant-a',
    })).toBe(canonicalAdminActionDigest({
      tenantRef: 'tenant-a',
      operation: 'credentials.revoke',
      approvalArtifact: 'different',
    }));
  });
});
