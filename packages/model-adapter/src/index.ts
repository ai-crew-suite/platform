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
import {
  SpanStatusCode,
  trace,
  type Span,
  type SpanOptions,
} from '@opentelemetry/api';
import {
  embedMany,
  generateText,
  streamText,
  type EmbeddingModel,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import type {
  BudgetLimits,
  EmbeddingProfile,
  EmbeddingProvider,
  EmbeddingContext,
  FinOpsLedgerStore,
  FinOpsSettlement,
  Money,
  ReservationRequest,
  SettledUsage,
  TenantRef,
  RunIdentity,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef, PlatformError } from '@ai-crew-suite/workflow-core';
import type {
  ModelExecutor,
  ModelRequest,
  ModelResponse,
  ModelUsage,
  ModelEligibilityPolicy,
} from '@ai-crew-suite/reasoning-core';
import type { ModelCandidate } from '@ai-crew-suite/reasoning-core';
import {
  CooldownRegistry,
  createModelUsage,
  resolveModelCandidates,
} from '@ai-crew-suite/reasoning-core';

/** Fully resolved, policy-eligible endpoint and its provider-neutral models. */
export interface ResolvedModelTarget extends ModelCandidate {
  readonly model: LanguageModel;
  readonly embeddingModel?: EmbeddingModel;
}

/** Resolves aliases and per-tenant credentials before any provider dispatch. */
export interface ModelTargetResolver {
  resolveCandidates(request: ModelRequest): Promise<readonly ResolvedModelTarget[]>;
}

/** Options for binding a governed model executor to the canonical embedding port. */
export interface EmbeddingProviderOptions {
  readonly executor: Pick<ModelExecutor, 'embed'>;
  readonly profile: EmbeddingProfile;
  readonly identity: RunIdentity;
}

/** Creates a provider-neutral embedding adapter over the governed model executor. */
export function createEmbeddingProvider(
  options: EmbeddingProviderOptions,
): EmbeddingProvider {
  const profile = Object.freeze({ ...options.profile });
  return Object.freeze({
    profile,
    validateProfile(expected: EmbeddingProfile): void {
      if (
        expected.profileId !== profile.profileId ||
        expected.modelId !== profile.modelId ||
        expected.dimensions !== profile.dimensions
      ) {
        throw new TypeError('Embedding provider profile is incompatible');
      }
    },
    async embed(
      texts: readonly string[],
      context?: EmbeddingContext,
    ): Promise<readonly (readonly number[])[]> {
      if (texts.length === 0) {
        return Object.freeze([]);
      }
      const tenantRef = createTenantRef(context?.tenantRef ?? options.identity.tenantRef);
      const runId = context?.runId ?? 'embedding';
      const identity = Object.freeze({
        ...options.identity,
        tenantRef,
      });
      return options.executor.embed({
        runId,
        stepId: context?.operationRef,
        tenantRef,
        identity,
        logicalModel: {
          profileId: profile.profileId,
          model: profile.modelId,
        },
        messages: [],
        values: texts,
      });
    },
  });
}

/** Strict pre-egress and pre-ingress redaction boundary for each candidate. */
export interface ModelRedactionPort {
  readonly mode: 'STRICT_REDACT';
  redactRequest(
    request: ModelRequest,
    destination: Pick<ResolvedModelTarget, 'endpointId' | 'maximumSensitivity'>,
  ): Promise<ModelRequest>;
  redactResponse(
    value: unknown,
    tenantRef: TenantRef,
  ): Promise<unknown>;
  redactEmbeddingInputs(
    values: readonly string[],
    tenantRef: TenantRef,
  ): Promise<readonly string[]>;
}

/** OTel attributes allowed for a model call after strict redaction. */
export type SafeSpanAttribute = string | number | boolean | string[];

/** One rate-card snapshot and idempotent settlement identity for a dispatch. */
export interface ModelDispatchAccounting {
  readonly limits: BudgetLimits;
  readonly reservation: ReservationRequest;
  readonly settlementId: string;
  readonly maxUnknownUsageCalls: number;
  readonly estimateCost: (usage: ModelUsage) => Money | undefined;
}

/** Constructs the immutable usage reservation for one actual provider call. */
export interface ModelAccountingPolicy {
  createDispatch(
    request: ModelRequest,
    target: ResolvedModelTarget,
    candidateOrdinal: number,
  ): ModelDispatchAccounting;
}

/** Failure classification prevents auth and policy errors poisoning endpoints. */
export type ModelFailure =
  | { readonly kind: 'dependency'; readonly retryAfterMs?: number }
  | { readonly kind: 'platform_profile_auth' }
  | { readonly kind: 'principal_auth' }
  | { readonly kind: 'policy_denied' }
  | { readonly kind: 'quota' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'terminal' };

/** Resolves provider failures without depending on vendor error classes. */
export type ModelFailureClassifier = (
  error: unknown,
  request: ModelRequest,
  target: ResolvedModelTarget,
) => ModelFailure;

/** Required strict span redaction port; raw content is disabled by default. */
export interface SpanRedactionPort {
  readonly mode: 'STRICT_REDACT';
  redact(
    attributes: Readonly<Record<string, SafeSpanAttribute>>,
  ): Readonly<Record<string, SafeSpanAttribute>>;
}

/** Runtime configuration for the single AI SDK boundary. */
export interface ModelExecutorOptions {
  readonly resolver: ModelTargetResolver;
  readonly redaction: ModelRedactionPort;
  readonly ledger: FinOpsLedgerStore;
  readonly accounting: ModelAccountingPolicy;
  readonly spanRedaction: SpanRedactionPort;
  readonly cooldowns: CooldownRegistry;
  readonly inCallCandidateLimit: number;
  readonly classifyFailure: ModelFailureClassifier;
  readonly eligibilityPolicy?: ModelEligibilityPolicy;
  readonly skillBundleVersion?: string;
  readonly runtime?: InferenceRuntime;
}

/** Minimal single-dispatch runtime seam used by deterministic provider stubs. */
export interface InferenceRuntime {
  generate(
    model: LanguageModel,
    request: ModelRequest,
    messages: readonly ModelMessage[],
  ): Promise<ModelResponse>;
  stream(
    model: LanguageModel,
    request: ModelRequest,
    messages: readonly ModelMessage[],
  ): AsyncIterable<ModelResponse>;
  embed(
    model: EmbeddingModel,
    request: ModelRequest,
    values: readonly string[],
  ): Promise<readonly (readonly number[])[]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isModelMessage(value: unknown): value is ModelMessage {
  if (!isRecord(value)) return false;
  return ['system', 'user', 'assistant', 'tool'].includes(String(value['role']));
}

function projectMessages(messages: readonly unknown[]): readonly ModelMessage[] {
  if (!messages.every(isModelMessage)) {
    throw new TypeError('Model messages do not match the provider-neutral message contract');
  }
  return messages;
}

function usageFromUnknown(value: unknown): ModelUsage {
  if (!isRecord(value)) {
    return createModelUsage(undefined);
  }
  const inputTokens = value['inputTokens'];
  const outputTokens = value['outputTokens'];
  const totalTokens = value['totalTokens'];
  if (
    (inputTokens !== undefined && (
      typeof inputTokens !== 'number' ||
      !Number.isSafeInteger(inputTokens) ||
      inputTokens < 0
    )) ||
    (outputTokens !== undefined && (
      typeof outputTokens !== 'number' ||
      !Number.isSafeInteger(outputTokens) ||
      outputTokens < 0
    )) ||
    (totalTokens !== undefined && (
      typeof totalTokens !== 'number' ||
      !Number.isSafeInteger(totalTokens) ||
      totalTokens < 0
    ))
  ) {
    return createModelUsage(undefined);
  }
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return createModelUsage(undefined);
  }
  return createModelUsage({
    ...(typeof inputTokens !== 'number' ? {} : { inputTokens }),
    ...(typeof outputTokens !== 'number' ? {} : { outputTokens }),
    ...(typeof totalTokens !== 'number' ? {} : { totalTokens }),
  });
}

function toolCallsFromUnknown(value: unknown): ModelResponse['toolCalls'] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((call, index) => {
    if (
      !isRecord(call) ||
      typeof call['toolCallId'] !== 'string' ||
      typeof call['toolName'] !== 'string'
    ) {
      throw new TypeError(`Provider returned malformed tool proposal at index ${index}`);
    }
    return {
      toolCallId: call['toolCallId'],
      toolName: call['toolName'],
      args: call['input'] ?? call['args'],
    };
  });
}

function assertProposalOnlyTools(tools: ToolSet | undefined): void {
  if (tools === undefined) return;
  for (const [name, tool] of Object.entries(tools)) {
    if (isRecord(tool) && typeof tool.execute === 'function') {
      throw new TypeError(`Tool "${name}" contains an executor; model calls may only propose tools`);
    }
  }
}

function toResponse(
  value: unknown,
  traceId?: string,
): ModelResponse {
  if (!isRecord(value) || typeof value['text'] !== 'string') {
    throw new TypeError('Provider returned an invalid generation response');
  }
  const response = isRecord(value['response']) ? value['response'] : undefined;
  const responseId = response?.['id'];
  return {
    text: value['text'],
    toolCalls: toolCallsFromUnknown(value['toolCalls']),
    ...(typeof value['finishReason'] === 'string'
      ? { finishReason: value['finishReason'] }
      : {}),
    usage: usageFromUnknown(value['usage']),
    ...(typeof responseId === 'string' ? { responseId } : {}),
    ...(traceId === undefined ? {} : { traceId }),
  };
}

function knownSettlementUsage(
  usage: ModelUsage,
  cost: Money | undefined,
): SettledUsage {
  if (
    usage.unknownUsage ||
    usage.inputTokens === undefined ||
    usage.outputTokens === undefined ||
    cost === undefined
  ) {
    return {
      status: 'UNKNOWN',
      inputTokens: null,
      outputTokens: null,
      estimatedCost: null,
    };
  }
  return {
    status: 'REPORTED',
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    estimatedCost: cost,
  };
}

function identityPrincipalId(request: ModelRequest): string {
  const principal = request.identity.initiator;
  return principal.kind === 'user'
    ? principal.entityRef
    : principal.servicePrincipalId;
}

class ModelRedactionError extends Error {
  constructor(cause: unknown) {
    super('Model response failed the strict redaction boundary', { cause });
    this.name = 'ModelRedactionError';
  }
}

/** AI SDK v7 adapter with SDK retries and inline tool execution disabled. */
export class VercelAiRuntime implements InferenceRuntime {
  /** Executes exactly one generation step and returns only platform data. */
  async generate(
    model: LanguageModel,
    request: ModelRequest,
    messages: readonly ModelMessage[],
  ): Promise<ModelResponse> {
    assertProposalOnlyTools(request.tools);
    const result = await generateText({
      model,
      messages: [...messages],
      ...(request.tools === undefined ? {} : { tools: request.tools }),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: request.maxOutputTokens }),
      ...(request.signal === undefined ? {} : { abortSignal: request.signal }),
      maxRetries: 0,
      stopWhen: () => true,
    });
    return toResponse(result);
  }

  /** Streams one provider step and withholds output until redaction completes. */
  async *stream(
    model: LanguageModel,
    request: ModelRequest,
    messages: readonly ModelMessage[],
  ): AsyncIterable<ModelResponse> {
    assertProposalOnlyTools(request.tools);
    const result = streamText({
      model,
      messages: [...messages],
      ...(request.tools === undefined ? {} : { tools: request.tools }),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      ...(request.maxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: request.maxOutputTokens }),
      ...(request.signal === undefined ? {} : { abortSignal: request.signal }),
      maxRetries: 0,
      stopWhen: () => true,
    });
    let text = '';
    let toolCalls: ModelResponse['toolCalls'] = [];
    let usage: ModelUsage = createModelUsage(undefined);
    let finishReason: string | undefined;
    for await (const part of result.fullStream) {
      if (!isRecord(part) || typeof part['type'] !== 'string') continue;
      if (part['type'] === 'text-delta' && typeof part['text'] === 'string') {
        text += part['text'];
      } else if (part['type'] === 'tool-call') {
        toolCalls = [...toolCalls, ...toolCallsFromUnknown([part])];
      } else if (part['type'] === 'finish') {
        usage = usageFromUnknown(part['totalUsage']);
        finishReason = typeof part['finishReason'] === 'string'
          ? part['finishReason']
          : undefined;
      }
    }
    yield {
      text,
      toolCalls,
      ...(finishReason === undefined ? {} : { finishReason }),
      usage,
    };
  }

  /** Creates embeddings without exposing SDK response objects. */
  async embed(
    model: EmbeddingModel,
    _request: ModelRequest,
    values: readonly string[],
  ): Promise<readonly (readonly number[])[]> {
    const result = await embedMany({
      model,
      values: [...values],
      maxRetries: 0,
    });
    return result.embeddings;
  }
}

/** Sole runtime ModelExecutor; each actual upstream call is metered and traced. */
export class AiModelExecutor implements ModelExecutor {
  private readonly runtime: InferenceRuntime;

  constructor(private readonly options: ModelExecutorOptions) {
    if (
      !Number.isSafeInteger(options.inCallCandidateLimit) ||
      options.inCallCandidateLimit < 1
    ) {
      throw new TypeError('inCallCandidateLimit must be a positive finite integer');
    }
    if (options.redaction.mode !== 'STRICT_REDACT') {
      throw new TypeError('Model execution requires STRICT_REDACT');
    }
    if (options.spanRedaction.mode !== 'STRICT_REDACT') {
      throw new TypeError('Model spans require STRICT_REDACT');
    }
    this.runtime = options.runtime ?? new VercelAiRuntime();
  }

  /** Generates one turn, redirecting only through bounded eligible candidates. */
  async generate(request: ModelRequest): Promise<ModelResponse> {
    assertProposalOnlyTools(request.tools);
    return this.withAgentSpan(request, () => this.generateOneTurn(request));
  }

  private async generateOneTurn(request: ModelRequest): Promise<ModelResponse> {
    const targets = await this.resolveTargets(request);
    const candidates = targets.slice(0, this.options.inCallCandidateLimit);
    let retryAfterMs: number | undefined;
    let lastFailure: unknown;
    for (const [index, target] of candidates.entries()) {
      const cooldownKey = CooldownRegistry.key(target.endpointId, target.credentialProfileId);
      const remainingMs = this.options.cooldowns.remainingMs(cooldownKey);
      if (remainingMs > 0) {
        retryAfterMs = Math.min(retryAfterMs ?? remainingMs, remainingMs);
        continue;
      }
      if (
        this.options.cooldowns.needsRecoveryProbe(cooldownKey) &&
        !this.options.cooldowns.admitRecoveryProbe(cooldownKey)
      ) {
        retryAfterMs = Math.min(retryAfterMs ?? 5_000, 5_000);
        continue;
      }
      if (request.signal?.aborted) {
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw new PlatformError('CANCELLED');
      }
      const accounting = this.options.accounting.createDispatch(request, target, index);
      let redactedRequest: ModelRequest;
      try {
        await this.reserveUnknownBudget(request, accounting);
        redactedRequest = await this.options.redaction.redactRequest(request, target);
        await this.options.ledger.reserveMany(accounting.limits, [accounting.reservation]);
      } catch (error) {
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw error;
      }
      let result: ModelResponse;
      let dispatched = false;
      try {
        result = await this.withInferenceSpan(
          request,
          target,
          'chat',
          async span => {
            dispatched = true;
            const response = await this.runtime.generate(
              target.model,
              redactedRequest,
              projectMessages(redactedRequest.messages),
            );
            return this.redactResponse(response, request, span);
          },
        );
      } catch (error) {
        if (dispatched) {
          await this.settleUnknown(request, accounting);
        } else {
          await this.options.ledger.release(accounting.reservation);
        }
        if (error instanceof ModelRedactionError) {
          this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
          throw error;
        }
        const failure = this.options.classifyFailure(error, request, target);
        if (failure.kind === 'dependency') {
          this.options.cooldowns.recordFailure(
            cooldownKey,
            'dependency',
            failure.retryAfterMs,
          );
          const delay = this.options.cooldowns.remainingMs(cooldownKey);
          retryAfterMs = Math.min(retryAfterMs ?? delay, delay);
          lastFailure = error;
          continue;
        }
        if (failure.kind === 'platform_profile_auth') {
          this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
          lastFailure = error;
          continue;
        }
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw error;
      }
      this.options.cooldowns.recordSuccess(cooldownKey);
      await this.settle(request, target, accounting, result.usage);
      return result;
    }
    if (retryAfterMs !== undefined) {
      throw new PlatformError('RATE_LIMITED', { retryAfterMs });
    }
    if (lastFailure !== undefined) {
      throw lastFailure;
    }
    throw new PlatformError('NO_ELIGIBLE_MODEL');
  }

  /** Buffers each target until redaction so no partial output escapes on failover. */
  async *stream(request: ModelRequest): AsyncIterable<ModelResponse> {
    assertProposalOnlyTools(request.tools);
    const response = await this.withAgentSpan(request, () => this.streamOneTurn(request));
    yield response;
  }

  private async streamOneTurn(request: ModelRequest): Promise<ModelResponse> {
    const candidates = (await this.resolveTargets(request))
      .slice(0, this.options.inCallCandidateLimit);
    let retryAfterMs: number | undefined;
    let lastFailure: unknown;
    for (const [index, target] of candidates.entries()) {
      const cooldownKey = CooldownRegistry.key(target.endpointId, target.credentialProfileId);
      const remainingMs = this.options.cooldowns.remainingMs(cooldownKey);
      if (remainingMs > 0) {
        retryAfterMs = Math.min(retryAfterMs ?? remainingMs, remainingMs);
        continue;
      }
      if (
        this.options.cooldowns.needsRecoveryProbe(cooldownKey) &&
        !this.options.cooldowns.admitRecoveryProbe(cooldownKey)
      ) {
        retryAfterMs = Math.min(retryAfterMs ?? 5_000, 5_000);
        continue;
      }
      if (request.signal?.aborted) {
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw new PlatformError('CANCELLED');
      }
      const accounting = this.options.accounting.createDispatch(request, target, index);
      let redactedRequest: ModelRequest;
      try {
        await this.reserveUnknownBudget(request, accounting);
        redactedRequest = await this.options.redaction.redactRequest(request, target);
        await this.options.ledger.reserveMany(accounting.limits, [accounting.reservation]);
      } catch (error) {
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw error;
      }
      let response: ModelResponse;
      let dispatched = false;
      try {
        response = await this.withInferenceSpan(request, target, 'chat', async span => {
          let last: ModelResponse | undefined;
          const parts = this.runtime.stream(
            target.model,
            redactedRequest,
            projectMessages(redactedRequest.messages),
          );
          dispatched = true;
          for await (const part of parts) {
            last = await this.redactResponse(part, request, span);
          }
          if (last === undefined) {
            throw new TypeError('Provider stream completed without a response');
          }
          return last;
        });
      } catch (error) {
        if (dispatched) {
          await this.settleUnknown(request, accounting);
        } else {
          await this.options.ledger.release(accounting.reservation);
        }
        if (error instanceof ModelRedactionError) {
          this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
          throw error;
        }
        const failure = this.options.classifyFailure(error, request, target);
        if (failure.kind === 'dependency') {
          this.options.cooldowns.recordFailure(
            cooldownKey,
            'dependency',
            failure.retryAfterMs,
          );
          const delay = this.options.cooldowns.remainingMs(cooldownKey);
          retryAfterMs = Math.min(retryAfterMs ?? delay, delay);
          lastFailure = error;
          continue;
        }
        if (failure.kind === 'platform_profile_auth') {
          this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
          lastFailure = error;
          continue;
        }
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw error;
      }
      this.options.cooldowns.recordSuccess(cooldownKey);
      await this.settle(request, target, accounting, response.usage);
      return response;
    }
    if (retryAfterMs !== undefined) {
      throw new PlatformError('RATE_LIMITED', { retryAfterMs });
    }
    if (lastFailure !== undefined) {
      throw lastFailure;
    }
    throw new PlatformError('NO_ELIGIBLE_MODEL');
  }

  /** Embeds text through bounded failover, tenant redaction and settlement. */
  async embed(
    request: ModelRequest & { readonly values: readonly string[] },
  ): Promise<readonly (readonly number[])[]> {
    const candidates = (await this.resolveTargets(request))
      .filter(target => target.embeddingModel !== undefined)
      .slice(0, this.options.inCallCandidateLimit);
    let retryAfterMs: number | undefined;
    let lastFailure: unknown;
    for (const [index, target] of candidates.entries()) {
      const embeddingModel = target.embeddingModel;
      if (embeddingModel === undefined) continue;
      const cooldownKey = CooldownRegistry.key(target.endpointId, target.credentialProfileId);
      const remainingMs = this.options.cooldowns.remainingMs(cooldownKey);
      if (remainingMs > 0) {
        retryAfterMs = Math.min(retryAfterMs ?? remainingMs, remainingMs);
        continue;
      }
      if (
        this.options.cooldowns.needsRecoveryProbe(cooldownKey) &&
        !this.options.cooldowns.admitRecoveryProbe(cooldownKey)
      ) {
        retryAfterMs = Math.min(retryAfterMs ?? 5_000, 5_000);
        continue;
      }
      if (request.signal?.aborted) {
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw new PlatformError('CANCELLED');
      }
      const accounting = this.options.accounting.createDispatch(request, target, index);
      let redactedRequest: ModelRequest;
      let values: readonly string[];
      try {
        await this.reserveUnknownBudget(request, accounting);
        redactedRequest = await this.options.redaction.redactRequest(request, target);
        values = await this.options.redaction.redactEmbeddingInputs(
          request.values,
          request.tenantRef,
        );
        await this.options.ledger.reserveMany(accounting.limits, [accounting.reservation]);
      } catch (error) {
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw error;
      }
      let embeddings: readonly (readonly number[])[];
      let dispatched = false;
      try {
        embeddings = await this.withInferenceSpan(
          request,
          target,
          'embedding',
          async () => {
            dispatched = true;
            const result = await this.runtime.embed(embeddingModel, redactedRequest, values);
            if (
              !Array.isArray(result) ||
              result.some(vector =>
                !Array.isArray(vector) ||
                vector.some(value => typeof value !== 'number' || !Number.isFinite(value)),
              )
            ) {
              throw new TypeError('Provider returned malformed embedding vectors');
            }
            return result;
          },
        );
      } catch (error) {
        if (dispatched) {
          await this.settleUnknown(request, accounting);
        } else {
          await this.options.ledger.release(accounting.reservation);
        }
        const failure = this.options.classifyFailure(error, request, target);
        if (failure.kind === 'dependency') {
          this.options.cooldowns.recordFailure(
            cooldownKey,
            'dependency',
            failure.retryAfterMs,
          );
          const delay = this.options.cooldowns.remainingMs(cooldownKey);
          retryAfterMs = Math.min(retryAfterMs ?? delay, delay);
          lastFailure = error;
          continue;
        }
        if (failure.kind === 'platform_profile_auth') {
          this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
          lastFailure = error;
          continue;
        }
        this.options.cooldowns.releaseRecoveryProbe(cooldownKey);
        throw error;
      }
      this.options.cooldowns.recordSuccess(cooldownKey);
      await this.settle(request, target, accounting, createModelUsage(undefined));
      return embeddings;
    }
    if (retryAfterMs !== undefined) {
      throw new PlatformError('RATE_LIMITED', { retryAfterMs });
    }
    if (lastFailure !== undefined) {
      throw lastFailure;
    }
    throw new PlatformError('NO_ELIGIBLE_MODEL');
  }

  private async resolveTargets(request: ModelRequest): Promise<readonly ResolvedModelTarget[]> {
    if (
      request.tenantRef.trim().length === 0 ||
      request.identity.tenantRef !== request.tenantRef ||
      (request.logicalModel.tenantRef !== undefined &&
        request.logicalModel.tenantRef !== request.tenantRef)
    ) {
      throw new PlatformError('TENANT_MISMATCH');
    }
    if (request.signal?.aborted) {
      throw new PlatformError('CANCELLED');
    }
    if (
      request.dataSensitivity !== 'public' &&
      request.dataSensitivity !== 'internal' &&
      request.dataSensitivity !== 'confidential' &&
      request.dataSensitivity !== 'restricted'
    ) {
      throw new TypeError('Model request requires a verified data-sensitivity classification');
    }
    const targets = await this.options.resolver.resolveCandidates(request);
    const resolution = resolveModelCandidates({
      tenantRef: request.tenantRef,
      verifiedTenantRef: request.identity.tenantRef,
      alias: request.logicalModel.profileId,
      sensitivity: request.dataSensitivity,
      policy: this.options.eligibilityPolicy ?? {},
      candidates: targets,
      cooldowns: this.options.cooldowns,
    });
    if (resolution.candidates.length === 0 && resolution.coolingDown.length > 0) {
      const retryAfterMs = Math.min(
        ...resolution.coolingDown.map(item => item.retryAfterMs),
      );
      throw new PlatformError('RATE_LIMITED', { retryAfterMs });
    }
    const targetsByKey = new Map(
      targets.map(target => [
        CooldownRegistry.key(target.endpointId, target.credentialProfileId),
        target,
      ]),
    );
    return resolution.candidates.flatMap(candidate => {
      const target = targetsByKey.get(
        CooldownRegistry.key(candidate.endpointId, candidate.credentialProfileId),
      );
      return target === undefined ? [] : [target];
    });
  }

  private async reserveUnknownBudget(
    request: ModelRequest,
    accounting: ModelDispatchAccounting,
  ): Promise<void> {
    if (
      !Number.isSafeInteger(accounting.maxUnknownUsageCalls) ||
      accounting.maxUnknownUsageCalls < 0 ||
      request.logicalRunId === undefined ||
      accounting.reservation.tenantRef !== request.tenantRef ||
      accounting.reservation.logicalRunId !== request.logicalRunId
    ) {
      throw new TypeError('Metering requires a logical run and finite unknown-usage allowance');
    }
    const summary = await this.options.ledger.getUsageSummary(
      request.tenantRef,
      accounting.reservation.logicalRunId,
    );
    if (summary.unknownUsage.count >= accounting.maxUnknownUsageCalls) {
      throw new PlatformError('FINOPS_UNKNOWN_USAGE_LIMIT');
    }
  }

  private async settle(
    request: ModelRequest,
    target: ResolvedModelTarget,
    accounting: ModelDispatchAccounting,
    usage: ModelUsage,
  ): Promise<void> {
    const estimatedCost = accounting.estimateCost(usage);
    const normalized = knownSettlementUsage(usage, estimatedCost);
    const settlement: FinOpsSettlement = {
      ...accounting.reservation,
      settlementId: accounting.settlementId,
      usage: normalized,
    };
    await this.options.ledger.settle(settlement);
    if (normalized.status === 'UNKNOWN' && request.logicalRunId === undefined) {
      throw new TypeError(`Unknown model usage for ${target.endpointId} has no logical run`);
    }
  }

  private async settleUnknown(
    _request: ModelRequest,
    accounting: ModelDispatchAccounting,
  ): Promise<void> {
    await this.options.ledger.settle({
      ...accounting.reservation,
      settlementId: accounting.settlementId,
      usage: {
        status: 'UNKNOWN',
        inputTokens: null,
        outputTokens: null,
        estimatedCost: null,
      },
    });
  }

  private async redactResponse(
    response: ModelResponse,
    request: ModelRequest,
    span: Span,
  ): Promise<ModelResponse> {
    let safeText: unknown;
    let safeToolCalls: unknown;
    try {
      safeText = await this.options.redaction.redactResponse(
        response.text,
        request.tenantRef,
      );
      safeToolCalls = await this.options.redaction.redactResponse(
        response.toolCalls,
        request.tenantRef,
      );
    } catch (error) {
      throw new ModelRedactionError(error);
    }
    const text = typeof safeText === 'string'
      ? safeText
      : (() => { throw new TypeError('Redaction returned a non-text model response'); })();
    if (!Array.isArray(safeToolCalls)) {
      throw new TypeError('Redaction returned invalid tool proposal data');
    }
    const usage = response.usage;
    this.setSafeSpanAttributes(span, {
      ...(usage.inputTokens === undefined
        ? {}
        : { 'gen_ai.usage.input_tokens': usage.inputTokens }),
      ...(usage.outputTokens === undefined
        ? {}
        : { 'gen_ai.usage.output_tokens': usage.outputTokens }),
    });
    return {
      ...response,
      text,
      toolCalls: toolCallsFromUnknown(safeToolCalls),
      traceId: span.spanContext().traceId,
    };
  }

  private async withInferenceSpan<T>(
    request: ModelRequest,
    target: ResolvedModelTarget,
    operation: 'chat' | 'embedding',
    execute: (span: Span) => Promise<T>,
  ): Promise<T> {
    const tracer = trace.getTracer('@ai-crew-suite/model-adapter');
    const safeAttributes = this.options.spanRedaction.redact({
        'gen_ai.operation.name': operation,
        'gen_ai.system': target.provider,
        'gen_ai.request.model': target.modelId,
        'gen_ai.prompt.version': request.promptVersion ?? 'unknown',
        ...(request.maxOutputTokens === undefined
          ? {}
          : { 'gen_ai.request.max_tokens': request.maxOutputTokens }),
        ...(request.temperature === undefined
          ? {}
          : { 'gen_ai.request.temperature': request.temperature }),
        ...(this.options.skillBundleVersion === undefined
          ? {}
          : { 'langfuse.trace.metadata.skillBundleVersion': this.options.skillBundleVersion }),
        tenantId: request.tenantRef,
        principalId: identityPrincipalId(request),
        workflowRunId: request.runId,
      });
    const spanOptions: SpanOptions = { attributes: safeAttributes };
    return tracer.startActiveSpan(
      operation,
      spanOptions,
      async span => {
        try {
          return await execute(span);
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  private async withAgentSpan<T>(
    request: ModelRequest,
    execute: () => Promise<T>,
  ): Promise<T> {
    const tracer = trace.getTracer('@ai-crew-suite/model-adapter');
    const attributes: Readonly<Record<string, SafeSpanAttribute>> = {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.request.model': request.logicalModel.profileId,
      'gen_ai.prompt.version': request.promptVersion ?? 'unknown',
      tenantId: request.tenantRef,
      principalId: identityPrincipalId(request),
      workflowRunId: request.runId,
    };
    return tracer.startActiveSpan('invoke_agent', async span => {
      try {
        this.setSafeSpanAttributes(span, attributes);
        return await execute();
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  private setSafeSpanAttributes(
    span: Span,
    attributes: Readonly<Record<string, SafeSpanAttribute>>,
  ): void {
    const safeAttributes = this.options.spanRedaction.redact(attributes);
    for (const [key, value] of Object.entries(safeAttributes)) {
      span.setAttribute(key, value);
    }
  }
}

/** Utility used by adapter integrations to create bounded stream event IDs. */
export function canonicalStreamSpanOptions(
  request: ModelRequest,
): Readonly<Record<string, SafeSpanAttribute>> {
  return {
    tenantId: request.tenantRef,
    principalId: identityPrincipalId(request),
    workflowRunId: request.runId,
    'gen_ai.request.model': request.logicalModel.profileId,
    'gen_ai.prompt.version': request.promptVersion ?? 'unknown',
  };
}

export * from './readiness.js';
