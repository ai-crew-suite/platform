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
const inspectCustom = Symbol.for('nodejs.util.inspect.custom');

/** Fixed, secret-free provider diagnostic vocabulary. */
export type OAuth2ProviderErrorCode =
  | 'provider_account_mismatch'
  | 'provider_identification_failed'
  | 'provider_configuration_error'
  | 'upstream_request_failed'
  | 'upstream_response_invalid'
  | 'upstream_response_too_large'
  | 'upstream_redirect_rejected'
  | 'upstream_timeout'
  | 'UPSTREAM_CONCURRENCY_LIMITED'
  | 'insufficient_permission';

/** Sanitized OAuth2 provider failure with closed retry metadata. */
export class OAuth2ProviderError extends Error {
  public readonly code: OAuth2ProviderErrorCode;
  public readonly retryAfterSeconds?: number;

  public constructor(
    code: OAuth2ProviderErrorCode,
    retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'OAuth2ProviderError';
    this.code = code;
    if (
      retryAfterSeconds !== undefined &&
      Number.isSafeInteger(retryAfterSeconds) &&
      retryAfterSeconds >= 0 &&
      retryAfterSeconds <= 300
    ) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
    Object.freeze(this);
  }

  /** Returns only fixed diagnostic code and bounded retry metadata. */
  public toJSON(): Readonly<Record<string, string | number>> {
    return Object.freeze({
      code: this.code,
      ...(this.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: this.retryAfterSeconds }),
    });
  }

  /** Prevents stack and cause formatting from exposing provider material. */
  public override toString(): string {
    return this.code;
  }

  /** Keeps custom inspection identical to the serialized diagnostic. */
  public [inspectCustom](): string {
    return this.code;
  }
}
