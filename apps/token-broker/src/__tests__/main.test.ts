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
import { validateTokenBrokerRuntimeConfig } from '../main.js';

describe('token broker runtime configuration', () => {
  it('requires a separate break-glass token and an authenticator when mTLS is required', () => {
    expect(() => validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'worker-token',
    })).toThrow('distinct BREAK_GLASS_TOKEN');

    expect(() => validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
      mtlsRequired: true,
    })).toThrow('no workload authenticator');

    expect(validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
      mtlsRequired: true,
    }, true).mtlsRequired).toBe(true);
  });
});
