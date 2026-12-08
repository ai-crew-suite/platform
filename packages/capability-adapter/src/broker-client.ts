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
import type {
  CredentialIntent,
  CredentialLease,
  TokenBroker,
} from '@ai-crew-suite/workflow-core';

/** HTTP configuration for the isolated B2 token broker. */
export interface TokenBrokerClientConfig {
  readonly baseUrl: string;
  readonly internalServiceToken: string;
  readonly timeoutMs?: number;
}

/** Minimal provider-agnostic HTTP client for B2 token exchange. */
export class HttpTokenBrokerClient implements TokenBroker {
  public constructor(private readonly config: TokenBrokerClientConfig) {}

  /** Exchanges an intent for a short-lived envelope through the broker. */
  public async acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.timeoutMs ?? 10_000,
    );
    const combined = AbortSignal.any([signal, controller.signal]);
    try {
      const response = await fetch(`${this.config.baseUrl}/internal/v1/tokens/exchange`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.internalServiceToken}`,
        },
        body: JSON.stringify(intent),
        signal: combined,
      });
      if (response.status === 503) {
        throw new Error('TOKEN_BROKER_UNAVAILABLE');
      }
      if (!response.ok) {
        throw new Error(`TOKEN_BROKER_HTTP_${response.status}`);
      }
      const lease = await response.json() as CredentialLease;
      return lease;
    } finally {
      clearTimeout(timeout);
    }
  }
}
