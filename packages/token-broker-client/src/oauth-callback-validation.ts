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
import { oauthInputError } from './errors.js';
import {
  exactRecord,
  hasControlCharacter,
  isRecord,
  stringValue,
} from './validation.js';

/** Browser-facing OAuth callback parameters accepted by the owning route. */
export interface OAuthCallbackParameters {
  readonly state: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly providerAccountId: string;
  readonly iss?: string;
  readonly error?: string;
  readonly errorDescription?: string;
  readonly postConnectRedirectUri?: string;
}

const OPTIONAL_KEYS = [
  'iss',
  'error',
  'errorDescription',
  'error_description',
  'postConnectRedirectUri',
];
const BASE_REQUIRED_KEYS = ['state', 'code', 'providerAccountId'];
const VERIFIER_KEYS = ['codeVerifier', 'code_verifier'];

function boundedString(value: unknown, maximum: number): string | undefined {
  const text = stringValue(value);
  return text !== undefined && text.length <= maximum ? text : undefined;
}

function exactCallbackKeys(value: Readonly<Record<string, unknown>>): boolean {
  const allowed = [
    ...BASE_REQUIRED_KEYS,
    ...VERIFIER_KEYS,
    ...OPTIONAL_KEYS,
  ];
  const keys = Object.keys(value);
  return keys.every(key => allowed.includes(key)) &&
    BASE_REQUIRED_KEYS.every(key => keys.includes(key)) &&
    VERIFIER_KEYS.filter(key => keys.includes(key)).length === 1 &&
    Reflect.ownKeys(value).every(key => typeof key === 'string');
}

/** Validates and copies the pure browser callback parameter projection. */
export function validateOAuthCallbackParameters(
  input: unknown,
): OAuthCallbackParameters {
  const record = exactRecord(input, [...BASE_REQUIRED_KEYS, 'codeVerifier']) ?? (
    isRecord(input) &&
    exactCallbackKeys(input)
      ? input
      : undefined
  );
  if (!record) throw oauthInputError();
  const state = stringValue(record['state']);
  const code = stringValue(record['code']);
  const codeVerifier = stringValue(
    record['codeVerifier'] ?? record['code_verifier'],
  );
  const providerAccountId = stringValue(record['providerAccountId'])?.trim();
  const iss = boundedString(record['iss'], 512);
  const error = boundedString(record['error'], 128);
  const errorDescription = boundedString(
    record['errorDescription'] ?? record['error_description'],
    512,
  );
  const postConnectRedirectUri = boundedString(
    record['postConnectRedirectUri'],
    2_048,
  );
  if (
    !state ||
    state.length < 32 ||
    state.length > 256 ||
    !/^[A-Za-z0-9._~-]+$/u.test(state) ||
    !code ||
    code.length > 2_048 ||
    !/^[\u0020-\u007e]+$/u.test(code) ||
    !codeVerifier ||
    codeVerifier.length < 43 ||
    codeVerifier.length > 128 ||
    !/^[A-Za-z0-9._~-]+$/u.test(codeVerifier) ||
    !providerAccountId ||
    providerAccountId.length > 256 ||
    hasControlCharacter(providerAccountId) ||
    (
      Object.hasOwn(record, 'iss') &&
      iss === undefined
    ) ||
    (
      Object.hasOwn(record, 'error') &&
      error === undefined
    ) ||
    (
      (
        Object.hasOwn(record, 'errorDescription') ||
        Object.hasOwn(record, 'error_description')
      ) &&
      errorDescription === undefined
    ) ||
    (
      Object.hasOwn(record, 'postConnectRedirectUri') &&
      postConnectRedirectUri === undefined
    )
  ) {
    throw oauthInputError();
  }
  return Object.freeze({
    state,
    code,
    codeVerifier,
    providerAccountId,
    ...(iss === undefined ? {} : { iss }),
    ...(error === undefined ? {} : { error }),
    ...(errorDescription === undefined ? {} : { errorDescription }),
    ...(postConnectRedirectUri === undefined ? {} : { postConnectRedirectUri }),
  });
}
