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
import { OAuth2ProviderError } from './errors.js';

const maximumLimitBytes = 1_048_576;

function validateLimit(limitBytes: number): void {
  if (
    !Number.isSafeInteger(limitBytes) ||
    limitBytes < 1 ||
    limitBytes > maximumLimitBytes
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
}

function bytes(value: unknown): Uint8Array | undefined {
  if (typeof value === 'string') {
    return new TextEncoder().encode(value);
  }
  return value instanceof Uint8Array ? value : undefined;
}

async function cancelNode(
  body: NodeJS.ReadableStream,
): Promise<void> {
  if ('destroy' in body && typeof body.destroy === 'function') {
    body.destroy();
  }
}

/** Incrementally reads one stream without retaining over-limit response bytes. */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | NodeJS.ReadableStream,
  limitBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  validateLimit(limitBytes);
  if (signal.aborted) {
    throw new OAuth2ProviderError('upstream_timeout');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const append = (value: unknown): void => {
    const chunk = bytes(value);
    if (chunk === undefined) {
      throw new OAuth2ProviderError('upstream_response_invalid');
    }
    if (chunk.byteLength > limitBytes - total) {
      throw new OAuth2ProviderError('upstream_response_too_large');
    }
    total += chunk.byteLength;
    chunks.push(new Uint8Array(chunk));
  };
  if (body instanceof ReadableStream) {
    const reader = body.getReader();
    try {
      while (true) {
        if (signal.aborted) {
          await reader.cancel();
          throw new OAuth2ProviderError('upstream_timeout');
        }
        const next = await reader.read();
        if (next.done) {
          break;
        }
        try {
          append(next.value);
        } catch (error) {
          await reader.cancel();
          throw error;
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    try {
      for await (const chunk of body) {
        if (signal.aborted) {
          await cancelNode(body);
          throw new OAuth2ProviderError('upstream_timeout');
        }
        try {
          append(chunk);
        } catch (error) {
          await cancelNode(body);
          throw error;
        }
      }
    } finally {
      if (signal.aborted) {
        await cancelNode(body);
      }
    }
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
    chunk.fill(0);
  }
  return result;
}
