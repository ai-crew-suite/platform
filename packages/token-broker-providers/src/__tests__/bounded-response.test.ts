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
import { readBoundedBody } from '../oauth2/bounded-reader.js';
import { OAuth2ProviderError } from '../oauth2/errors.js';

describe('bounded OAuth2 response reader', () => {
  it.each([65_536, 262_144])(
    'cancels a stream crossing the %i byte profile',
    async limit => {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(limit));
          controller.enqueue(new Uint8Array([1]));
        },
        cancel() {
          cancelled = true;
        },
      });
      await expect(readBoundedBody(
        body,
        limit,
        new AbortController().signal,
      )).rejects.toEqual(new OAuth2ProviderError(
        'upstream_response_too_large',
      ));
      expect(cancelled).toBe(true);
    },
  );

  it('rejects configuration beyond the hard one MiB ceiling', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    await expect(readBoundedBody(
      body,
      1_048_577,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'provider_configuration_error' });
  });

  it('does not attach partial canary bytes to a thrown value', async () => {
    const canary = new TextEncoder().encode('RAW-BODY-CANARY');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(canary);
        controller.enqueue(new Uint8Array(100));
      },
    });
    try {
      await readBoundedBody(body, 16, new AbortController().signal);
      throw new Error('expected bounded reader failure');
    } catch (error) {
      expect(String(error)).not.toContain('RAW-BODY-CANARY');
      expect(JSON.stringify(error)).not.toContain('RAW-BODY-CANARY');
    }
  });
});
