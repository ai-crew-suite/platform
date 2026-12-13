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
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { PlatformError } from '@ai-crew-suite/workflow-core';

/** Configured HMAC identity for one approved external webhook adapter. */
export interface WebhookBinding {
  readonly principalId: string;
  readonly secret: string;
}

/** Verifies timestamp, delivery identity, and constant-time HMAC before deduplication. */
export async function verifyHmacWebhook(
  request: Request,
  binding: WebhookBinding | undefined,
  now = Date.now(),
): Promise<{
  readonly principalId: string;
  readonly payloadDigest: string;
}> {
  const timestamp = request.header('X-AI-Crew-Timestamp');
  const signature = request.header('X-AI-Crew-Signature');
  const deliveryId = request.header('X-AI-Crew-Delivery-ID') ?? '';
  if (!binding || !timestamp || !signature || !deliveryId) {
    throw new PlatformError('UNAUTHORIZED');
  }
  const timestampMs = Date.parse(timestamp);
  if (
    !Number.isFinite(timestampMs) ||
    Math.abs(now - timestampMs) > 5 * 60_000
  ) {
    throw new PlatformError('VALIDATION_FAILED');
  }
  const raw = (
    request as Request & { rawBody?: Buffer }
  ).rawBody ?? Buffer.from(JSON.stringify(request.body ?? null));
  const expected = createHmac('sha256', binding.secret)
    .update(timestamp)
    .update('\n')
    .update(deliveryId)
    .update('\n')
    .update(raw)
    .digest();
  const supplied = Buffer.from(signature.replace(/^sha256=/, ''), 'hex');
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    throw new PlatformError('UNAUTHORIZED');
  }
  return {
    principalId: binding.principalId,
    payloadDigest: createHash('sha256').update(raw).digest('hex'),
  };
}
