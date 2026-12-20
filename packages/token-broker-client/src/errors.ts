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

/** Stable sanitized error identifiers emitted by the client package. */
export type TokenBrokerClientErrorCode =
  | 'TOKEN_BROKER_CONFIG_INVALID'
  | 'TOKEN_BROKER_REQUEST_ABORTED'
  | 'TOKEN_BROKER_REQUEST_TIMEOUT'
  | 'TOKEN_BROKER_RESPONSE_TOO_LARGE'
  | 'TOKEN_BROKER_RESPONSE_MALFORMED'
  | 'TOKEN_BROKER_PROTOCOL_INVALID'
  | 'TOKEN_BROKER_UPSTREAM_UNAVAILABLE'
  | 'TOKEN_BROKER_PROTOCOL_MISMATCH'
  | 'TOKEN_BROKER_OAUTH_CONFIG_INVALID'
  | 'TOKEN_BROKER_OAUTH_INPUT_INVALID';

/** Sanitized client failure carrying no raw request or response material. */
export class TokenBrokerClientError extends Error {
  public constructor(
    public readonly code: TokenBrokerClientErrorCode,
    public readonly httpStatus?: number,
  ) {
    super(code);
    this.name = 'TokenBrokerClientError';
  }
}

export function configError(): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_CONFIG_INVALID');
}

export function protocolError(httpStatus?: number): TokenBrokerClientError {
  return new TokenBrokerClientError(
    'TOKEN_BROKER_PROTOCOL_INVALID',
    httpStatus,
  );
}

export function unavailableError(httpStatus?: number): TokenBrokerClientError {
  return new TokenBrokerClientError(
    'TOKEN_BROKER_UPSTREAM_UNAVAILABLE',
    httpStatus,
  );
}

export function oauthInputError(): TokenBrokerClientError {
  return new TokenBrokerClientError(
    'TOKEN_BROKER_OAUTH_INPUT_INVALID',
    400,
  );
}
