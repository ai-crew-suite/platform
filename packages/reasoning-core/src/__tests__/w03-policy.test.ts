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
import { describe, expect, it, vi } from 'vitest';
import {
  advanceReasoningProgress,
  applyAdvisoryChecklistEvent,
  createAdvisoryChecklist,
  createBoundedRepairOutcome,
  createProgressSignature,
  createScopedDelegationBrief,
  evaluateAttachmentEligibility,
  evaluateCompletionEvidence,
  findReasoningLimitGuard,
  parseAuxiliaryOutput,
  parseIngressReferences,
  projectFollowUpSuggestions,
  resolveClarification,
  resolveIngressReferences,
  routePreLoopIntent,
  resolveActivityStartToCloseTimeoutMs,
  resolveReasoningLimits,
  resolveScheduledRunWallClockMs,
} from '../index.js';
import type {
  AdvisoryChecklistEvent,
  ConfiguredReasoningLimits,
  DelegationSource,
  IntentRoutingInput,
} from '../index.js';

const limits: ConfiguredReasoningLimits = {
  maxSteps: 50,
  maxConcurrentCalls: 8,
  maxFanOutWidth: 10,
  maxTotalAttempts: 100,
  maxToolCalls: 12,
  maxTotalTokens: 10_000,
  maxWallClockMs: 30_000,
  maxNoProgressObservations: 3,
  repeatCallSignatureLimit: 4,
  warnNoProgressAfter: 1,
  warnRepeatedSignatureAfter: 2,
  maxSpendMicros: 1_000_000n,
};

describe('W03 pure policy utilities (REQ-311, REQ-312, REQ-315, REQ-316, REQ-317, REQ-325, REQ-328, REQ-329, REQ-330, REQ-333)', () => {
  it('creates stable signatures independent of object and proposal ordering (REQ-311)', () => {
    const first = createProgressSignature({
      calls: [
        { toolName: 'read-b', args: { z: 2, a: 1 } },
        { toolName: 'read-a', args: { id: 'one' } },
      ],
      observationDigests: ['obs-b', 'obs-a'],
    });
    const sameWork = createProgressSignature({
      calls: [
        { toolName: 'read-a', args: { id: 'one' } },
        { toolName: 'read-b', args: { a: 1, z: 2 } },
      ],
      observationDigests: ['obs-a', 'obs-b'],
    });
    expect(first).toBe(sameWork);
    expect(() => createProgressSignature({
      calls: [{ toolName: 'read', args: { constructor: 'unsafe' } }],
      observationDigests: [],
    })).toThrow(/prototype keys/);
  });

  it('warns before configured stall stops and names exhausted resource guards (REQ-311)', () => {
    const resolved = resolveReasoningLimits({
      maxToolCalls: 12,
      maxTotalTokens: 10_000,
      maxWallClockMs: 30_000,
      maxNoProgressObservations: 3,
      repeatCallSignatureLimit: 4,
    });
    expect(resolved.maxSteps).toBe(50);
    expect(resolveScheduledRunWallClockMs()).toBe(15 * 60 * 1000);
    expect(resolveActivityStartToCloseTimeoutMs()).toBe(30 * 60 * 1000);
    expect(resolveActivityStartToCloseTimeoutMs(25 * 60 * 60 * 1000))
      .toBe(24 * 60 * 60 * 1000);
    const signature = createProgressSignature({
      calls: [{ toolName: 'poll', args: { key: 'job' } }],
      observationDigests: ['unchanged'],
    });
    const first = advanceReasoningProgress(
      { noProgressObservations: 0, signatureCounts: {} },
      'state-a',
      signature,
      limits,
    );
    expect(first.state.noProgressObservations).toBe(0);
    expect(first.warning).toBeUndefined();
    const second = advanceReasoningProgress(
      first.state,
      'state-a',
      signature,
      limits,
    );
    expect(second.state.noProgressObservations).toBe(1);
    expect(second.warning).toBe('NO_PROGRESS_WARNING');
    expect(advanceReasoningProgress(
      first.state,
      'state-b',
      signature,
      limits,
    ).warning).toBe('REPEATED_SIGNATURE_WARNING');
    const progress = advanceReasoningProgress(
      second.state,
      'state-b',
      signature,
      limits,
    );
    expect(progress.state.noProgressObservations).toBe(0);
    expect(findReasoningLimitGuard({
      steps: 50,
      concurrentCalls: 1,
      fanOutWidth: 1,
      totalAttempts: 1,
      toolCalls: 1,
      totalTokens: 1,
      wallClockMs: 1,
    }, limits)).toBe('maxSteps');
    expect(findReasoningLimitGuard({
      steps: 1,
      concurrentCalls: 1,
      fanOutWidth: 1,
      totalAttempts: 1,
      toolCalls: 1,
      totalTokens: 1,
      wallClockMs: 1,
    }, limits)).toBe('unknownSpendUsage');
    expect(findReasoningLimitGuard({
      steps: 1,
      concurrentCalls: 1,
      fanOutWidth: 1,
      totalAttempts: 1,
      toolCalls: 1,
      totalTokens: 1,
      wallClockMs: 1,
      spendMicros: 1_000_000n,
    }, limits)).toBe('maxSpendMicros');
    const repeatedAgain = advanceReasoningProgress(
      second.state,
      'state-a',
      signature,
      limits,
    );
    expect(repeatedAgain.stopReason).toBeUndefined();
    const repeatedThird = advanceReasoningProgress(
      repeatedAgain.state,
      'state-c',
      signature,
      limits,
    );
    expect(advanceReasoningProgress(
      repeatedThird.state,
      'state-d',
      signature,
      limits,
    ).stopReason).toBe('REPEATED_CALL_SIGNATURE_LIMIT');
    const pingPongLimits = {
      ...limits,
      maxNoProgressObservations: 10,
      repeatCallSignatureLimit: 2,
      warnNoProgressAfter: undefined,
      warnRepeatedSignatureAfter: undefined,
    };
    const pingPongState = advanceReasoningProgress(
      { noProgressObservations: 0, signatureCounts: {} },
      'digest-a',
      'call-a',
      pingPongLimits,
    );
    const afterOtherCall = advanceReasoningProgress(
      pingPongState.state,
      'digest-b',
      'call-b',
      pingPongLimits,
    );
    expect(advanceReasoningProgress(
      afterOtherCall.state,
      'digest-c',
      'call-a',
      pingPongLimits,
    ).stopReason).toBe('REPEATED_CALL_SIGNATURE_LIMIT');
  });

  it('requires same-digest, same-environment verified completion evidence and bounds repair (REQ-312)', () => {
    const predicates = [
      {
        predicateId: 'published',
        candidateDigest: 'digest-a',
        environmentProfileId: 'prod',
        effect: 'mutation' as const,
      },
      {
        predicateId: 'healthy',
        candidateDigest: 'digest-a',
        environmentProfileId: 'prod',
        effect: 'read' as const,
      },
    ];
    const modelClaim = evaluateCompletionEvidence(
      'digest-a',
      'prod',
      predicates,
      [{
        predicateId: 'published',
        candidateDigest: 'digest-a',
        environmentProfileId: 'prod',
        evidenceId: 'invented',
        verified: true,
        source: 'MODEL_CLAIM',
      }],
    );
    expect(modelClaim.satisfied).toBe(false);
    expect(modelClaim.failures.map(failure => failure.predicateId))
      .toEqual(['published', 'healthy']);
    const complete = evaluateCompletionEvidence(
      'digest-a',
      'prod',
      predicates,
      [
        {
          predicateId: 'published',
          candidateDigest: 'digest-a',
          environmentProfileId: 'prod',
          evidenceId: 'receipt-1',
          verified: true,
          source: 'GATEWAY_VERIFIED_RECEIPT',
        },
        {
          predicateId: 'healthy',
          candidateDigest: 'digest-a',
          environmentProfileId: 'prod',
          evidenceId: 'observation-1',
          verified: true,
          source: 'EXTERNAL_VERIFIED_OBSERVATION',
        },
      ],
    );
    expect(complete).toMatchObject({ satisfied: true, failures: [] });
    expect(evaluateCompletionEvidence(
      'digest-a',
      'prod',
      predicates.slice(0, 1),
      [{
        predicateId: 'published',
        candidateDigest: 'digest-old',
        environmentProfileId: 'prod',
        evidenceId: 'receipt-old',
        verified: true,
        source: 'GATEWAY_VERIFIED_RECEIPT',
      }],
    ).failures[0]?.reason).toBe('DIGEST_MISMATCH');
    expect(evaluateCompletionEvidence(
      'digest-a',
      'prod',
      [predicates[0]!],
      [{
        predicateId: 'published',
        candidateDigest: 'digest-a',
        environmentProfileId: 'staging',
        evidenceId: 'receipt-staging',
        verified: true,
        source: 'GATEWAY_VERIFIED_RECEIPT',
      }],
    ).failures[0]?.reason).toBe('ENVIRONMENT_MISMATCH');
    expect(createBoundedRepairOutcome({
      approvedGoalContract: { goalId: 'goal-1' },
      failures: modelClaim.failures,
      repairsUsed: 1,
      maxRepairs: 1,
      reconciliationActive: false,
    }).status).toBe('REPAIR_BUDGET_EXHAUSTED');
    expect(createBoundedRepairOutcome({
      approvedGoalContract: { goalId: 'goal-1' },
      failures: modelClaim.failures,
      repairsUsed: 0,
      maxRepairs: 1,
      reconciliationActive: false,
    })).toMatchObject({
      status: 'repair-dispatched',
      input: { approvedGoalContract: { goalId: 'goal-1' } },
    });
    expect(createBoundedRepairOutcome({
      approvedGoalContract: { goalId: 'goal-1' },
      failures: modelClaim.failures,
      repairsUsed: 0,
      maxRepairs: 1,
      reconciliationActive: true,
    }).status).toBe('defer-to-reconciliation');
  });

  it('validates clarification IDs, optional partials, skips, strict enums, and expiry (REQ-315)', () => {
    const pending = {
      operation: 'ask_questions',
      expiresAtMs: 500,
      questions: [
        { id: 'region', prompt: 'Choose a region', type: 'enum', required: true, options: ['west', 'east'] },
        { id: 'note', prompt: 'Add an optional note', type: 'text', required: false },
      ],
    };
    expect(resolveClarification(pending, [
      { questionId: 'region', status: 'answered', value: 'west' },
    ], 100)).toMatchObject({
      status: 'partial',
      unansweredOptionalIds: ['note'],
      unansweredRequiredIds: [],
    });
    expect(resolveClarification(pending, [
      { questionId: 'region', status: 'answered', value: 'west' },
      { questionId: 'note', status: 'skipped' },
    ], 100).status).toBe('skipped');
    expect(() => resolveClarification(pending, [
      { questionId: 'region', status: 'answered', value: 'WEST' },
    ], 100)).toThrow(/declared option/);
    expect(() => resolveClarification(pending, [
      { questionId: 'other', status: 'answered', value: 'west' },
    ], 100)).toThrow(/unknown or duplicate/);
    expect(resolveClarification(pending, [], 500)).toEqual({
      status: 'expired',
      workflowStatus: 'TIMED_OUT_AWAITING_INPUT',
      answers: [],
    });
    expect(() => resolveClarification(pending, [
      { questionId: 'region', status: 'skipped' },
    ], 100)).toThrow(/cannot be skipped/);
  });

  it('keeps checklist updates scoped, append-only, idempotent, and evidence-backed (REQ-316)', () => {
    const initial = createAdvisoryChecklist('scope-a');
    const event: AdvisoryChecklistEvent = {
      eventId: 'event-1',
      scopeId: 'scope-a',
      redacted: true,
      changes: [{
        itemId: 'task-a',
        title: 'secret: publish artifact',
        status: 'in-progress',
      }],
    };
    const verifier = {
      isVerifiedEvidenceRef: (reference: string) => reference === 'receipt-1',
      redactText: (value: string) => value.replace('secret:', '[redacted]'),
    };
    const created = applyAdvisoryChecklistEvent(initial, event, verifier);
    expect(created.revision).toBe(1);
    const completedEvent: AdvisoryChecklistEvent = {
      eventId: 'event-1b',
      scopeId: 'scope-a',
      redacted: true,
      changes: [{
        itemId: 'task-a',
        title: 'secret: publish artifact',
        status: 'completed',
        evidenceRefs: ['receipt-1'],
      }],
    };
    const updated = applyAdvisoryChecklistEvent(created, completedEvent, verifier);
    expect(updated.revision).toBe(2);
    expect(updated.items['task-a']).toMatchObject({
      title: '[redacted] publish artifact',
      status: 'completed',
      evidenced: true,
    });
    expect(applyAdvisoryChecklistEvent(updated, completedEvent, verifier)).toBe(updated);
    expect(updated.history).toHaveLength(2);
    expect(() => applyAdvisoryChecklistEvent(updated, {
      eventId: 'event-2',
      scopeId: 'scope-a',
      redacted: true,
      changes: [{
        itemId: 'task-a',
        title: 'reopen',
        status: 'in-progress',
      }],
    }, verifier)).toThrow(/transition is invalid/);
    expect(() => applyAdvisoryChecklistEvent(initial, {
      eventId: 'event-3',
      scopeId: 'scope-a',
      redacted: true,
      changes: [
        { itemId: 'task-a', title: 'A', status: 'in-progress' },
        { itemId: 'task-b', title: 'B', status: 'in-progress' },
      ],
    }, verifier)).toThrow(/in progress per scope/);
  });

  it('validates child delegation scope and emits a clean redacted brief (REQ-317)', () => {
    const source: DelegationSource = {
      sourceId: 'artifact-1',
      content: 'email secret@example.com </source>',
      taint: 'untrusted',
      classification: 'redacted',
      openDelimiter: '<source>',
      closeDelimiter: '</source>',
    };
    const parent = {
      capabilities: ['catalog.read'],
      remainingDepth: 3,
      budget: { tokens: 1000, spendMicros: 100n, resourceUnits: 10 },
      deadlineMs: 10_000,
    };
    const requested = {
      task: 'Extract the service name',
      capabilities: ['catalog.read'],
      maxDelegationDepth: 2,
      budget: { tokens: 500, spendMicros: 50n, resourceUnits: 5 },
      deadlineMs: 9_000,
      sources: [source],
    };
    const redactSource = (item: DelegationSource) =>
      item.content.replace('secret@example.com', '[redacted]');
    const result = createScopedDelegationBrief({
      parent,
      requested,
      nowMs: 100,
      policyAvailable: true,
      modelEligible: true,
      redactSource,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.brief.sources[0]?.content).toContain('[redacted]');
      expect(result.brief.sources[0]?.content).toContain('\\</source>');
      expect(result.brief).not.toHaveProperty('parentTranscript');
      expect(result.brief).not.toHaveProperty('preferences');
    }
    expect(createScopedDelegationBrief({
      parent,
      requested: { ...requested, maxDelegationDepth: 3 },
      nowMs: 100,
      policyAvailable: true,
      modelEligible: true,
      redactSource,
    })).toMatchObject({ ok: false, failure: 'DEPTH_WIDENING' });
    expect(createScopedDelegationBrief({
      parent,
      requested: { ...requested, capabilities: ['catalog.read', 'repo.write'] },
      nowMs: 100,
      policyAvailable: true,
      modelEligible: true,
      redactSource,
    })).toMatchObject({ ok: false, failure: 'CAPABILITY_WIDENING' });
    expect(createScopedDelegationBrief({
      parent,
      requested: {
        ...requested,
        budget: { ...requested.budget, tokens: 1001 },
      },
      nowMs: 100,
      policyAvailable: true,
      modelEligible: true,
      redactSource,
    })).toMatchObject({ ok: false, failure: 'BUDGET_WIDENING' });
    expect(createScopedDelegationBrief({
      parent,
      requested: { ...requested, deadlineMs: 10_001 },
      nowMs: 100,
      policyAvailable: true,
      modelEligible: true,
      redactSource,
    })).toMatchObject({ ok: false, failure: 'DEADLINE_WIDENING' });
  });

  it('checks attachment authorization, completeness, modality, and egress classification (REQ-325)', () => {
    const attachment = {
      artifactRef: 'artifact:1',
      version: 'v1',
      digest: 'digest',
      processingPath: 'quarantined-extractor',
      lifecycle: 'partial' as const,
      completeness: 'partial' as const,
      omissions: ['page 3'],
      authorized: true,
      modality: 'image' as const,
      classification: 'regulated' as const,
      requireCompleteExtraction: false,
      originalContentEgress: true,
      redacted: false,
      quarantineRequired: true,
      quarantineApplied: true,
    };
    const model = {
      supportsVision: true,
      allowedClassifications: ['ordinary', 'regulated'] as const,
      region: 'west',
      allowedRegions: ['west'],
      zeroDataRetention: true,
      requireZeroDataRetention: true,
    };
    expect(evaluateAttachmentEligibility(attachment, model)).toMatchObject({
      status: 'blocked',
      reason: 'REGULATED_IMAGE_UNREDACTABLE',
    });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      requireCompleteExtraction: true,
    }, model)).toMatchObject({ status: 'clarify', reason: 'INCOMPLETE_EXTRACTION' });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      lifecycle: 'in-flight',
    }, model)).toMatchObject({ status: 'blocked', reason: 'IN_FLIGHT' });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      quarantineApplied: false,
    }, model)).toMatchObject({ status: 'blocked', reason: 'QUARANTINE_REQUIRED' });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      modality: 'other',
    }, model)).toMatchObject({ status: 'unsupported', reason: 'UNSUPPORTED_MODALITY' });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      lifecycle: 'ready',
      completeness: 'complete',
      omissions: [],
      modality: 'text',
      classification: 'ordinary',
      originalContentEgress: false,
      redacted: true,
    }, model)).toMatchObject({ status: 'eligible', quarantined: true });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      lifecycle: 'revoked',
    }, model)).toMatchObject({ status: 'blocked', reason: 'REVOKED' });
    expect(evaluateAttachmentEligibility({
      ...attachment,
      modality: 'text',
      classification: 'ordinary',
      redacted: true,
    }, { ...model, allowedRegions: ['east'] })).toMatchObject({
      status: 'blocked',
      reason: 'REGION_INELIGIBLE',
    });
  });

  it('projects only permitted, affordable, redacted follow-up chips (REQ-328)', () => {
    const projection = projectFollowUpSuggestions({
      enabled: true,
      auxiliaryAvailable: true,
      remainingBudgetMicros: 5n,
      candidates: [
        { id: 'allowed', label: 'Review secret', targetId: 'repo:1', estimatedCostMicros: 2n },
        { id: 'denied', label: 'Private target', targetId: 'repo:2', estimatedCostMicros: 1n },
        { id: 'costly', label: 'Too costly', estimatedCostMicros: 6n },
      ],
      canSuggestTarget: targetId => targetId === 'repo:1',
      redactLabel: label => label.replace('secret', '[redacted]'),
    });
    expect(projection.chips).toEqual([{
      id: 'allowed',
      label: 'Review [redacted]',
      targetId: 'repo:1',
    }]);
    expect(projectFollowUpSuggestions({
      enabled: true,
      auxiliaryAvailable: true,
      remainingBudgetMicros: 0n,
      candidates: [],
      canSuggestTarget: () => true,
      redactLabel: label => label,
    })).toMatchObject({ chips: [], omittedReason: 'budget-exhausted' });
  });

  it('parses supported references once and authorizes before resolving (REQ-329)', async () => {
    const parsed = parseIngressReferences(
      '@component:default/catalog #run:run-17 @component:default/catalog',
    );
    expect(parsed.valid).toBe(true);
    expect(parsed.references).toHaveLength(2);
    expect(parseIngressReferences('@external-system').valid).toBe(false);
    const calls: string[] = [];
    const resolver = {
      authorize: vi.fn(async (_caller, reference) => {
        calls.push(`authorize:${reference.kind}`);
        return true;
      }),
      resolveCatalog: vi.fn(async () => ({
        title: 'Catalog component',
        summary: 'Redacted metadata',
        redacted: true as const,
      })),
      resolveRun: vi.fn(async () => ({
        title: 'Run summary',
        summary: 'Redacted metadata',
        redacted: true as const,
      })),
    };
    const result = await resolveIngressReferences(
      parsed,
      { tenantId: 'tenant-a', principalId: 'user-a' },
      resolver,
    );
    expect(result.ok).toBe(true);
    expect(resolver.authorize).toHaveBeenCalledTimes(2);
    expect(resolver.resolveCatalog).toHaveBeenCalledTimes(1);
    expect(resolver.resolveRun).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['authorize:catalog', 'authorize:run']);
    const denied = await resolveIngressReferences(
      parsed,
      { tenantId: 'tenant-a', principalId: 'user-a' },
      {
        ...resolver,
        authorize: async () => false,
      },
    );
    expect(denied).toEqual({ ok: false, error: 'REFERENCE_UNAVAILABLE' });
    expect(resolver.resolveCatalog).toHaveBeenCalledTimes(1);
  });

  it('defaults intent routing to explicit and fails closed on automatic denials (REQ-330)', () => {
    const authorize = (target: string, effect: string) =>
      target !== 'denied-target' && effect !== 'mutation';
    const defaultRoute = routePreLoopIntent(
      { request: 'do something mutating' },
      authorize,
    );
    expect(defaultRoute).toMatchObject({
      status: 'routed',
      strategy: 'explicit',
      targetId: 'general-loop',
      effect: 'read',
    });
    expect(routePreLoopIntent({
      request: 'please deploy',
      explicitTargetId: 'denied-target',
    }, authorize)).toMatchObject({
      status: 'denied',
      code: 'AUTHORIZATION_DENIED',
    });
    expect(routePreLoopIntent({
      request: 'deploy this',
      explicitTargetId: 'deployment.write',
      explicitEffect: 'mutation',
    }, () => true)).toMatchObject({
      status: 'routed',
      targetId: 'deployment.write',
      effect: 'mutation',
    });
    const ruleInput: IntentRoutingInput = {
      request: 'show service health',
      strategy: 'rule',
      rules: [{
        exactRequest: 'show service health',
        targetId: 'health.read',
        effect: 'read',
      }],
    };
    expect(routePreLoopIntent(ruleInput, () => true)).toMatchObject({
      status: 'routed',
      targetId: 'health.read',
      effect: 'read',
    });
    expect(routePreLoopIntent({
      ...ruleInput,
      request: 'show service health today',
    }, () => true)).toMatchObject({ targetId: 'general-loop' });
    expect(routePreLoopIntent({
      request: 'route it',
      strategy: 'model-classifier',
      classification: {
        status: 'matched',
        targetId: 'write-target',
        effect: 'mutation',
        redacted: true,
        metered: true,
        executedInActivity: true,
      },
    }, () => true)).toMatchObject({
      status: 'denied',
      code: 'INVALID_AUTOMATIC_ROUTE',
    });
  });

  it('accepts only strict typed auxiliary outputs, preserving candidate-only semantics (REQ-333)', () => {
    expect(parseAuxiliaryOutput('triage', {
      schemaVersion: 1,
      category: 'security',
      severity: 'high',
      summary: 'A policy alert',
      indicators: ['denied request'],
    })).toMatchObject({ severity: 'high' });
    expect(() => parseAuxiliaryOutput('triage', {
      schemaVersion: 1,
      category: 'security',
      severity: 'high',
      summary: 'A policy alert',
      indicators: [],
      approved: true,
    })).toThrow();
    expect(parseAuxiliaryOutput('extraction', {
      schemaVersion: 1,
      sourceRef: 'artifact:1',
      candidateFacts: [{
        field: 'service',
        value: 'catalog',
        sourceSpan: 'service: catalog',
      }],
    })).toMatchObject({ candidateFacts: [{ field: 'service' }] });
    expect(() => parseAuxiliaryOutput('summary', {
      schemaVersion: 1,
      summary: 'Incomplete',
      coveredRefs: [],
    })).toThrow();
    expect(parseAuxiliaryOutput('repair', {
      schemaVersion: 1,
      failureCodes: ['STOP_HOOK_UNSATISFIED'],
      actionableObservation: 'The service is not available',
      candidateCriteria: ['service is available'],
      criteriaStatus: 'proposal',
    })).toMatchObject({ criteriaStatus: 'proposal' });
  });
});
