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
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ProviderInstanceRegistry,
  LocalNodeCryptoKeyProvider,
  TokenBrokerEngine,
  createBrokerRuntime,
} from '../broker/index.js';

describe('capability broker compatibility shim', () => {
  it('re-exports only exact runtime public identities', () => {
    expect(typeof TokenBrokerEngine).toBe('function');
    expect(typeof LocalNodeCryptoKeyProvider).toBe('function');
    expect(typeof ProviderInstanceRegistry).toBe('function');
    expect(typeof createBrokerRuntime).toBe('function');
  });

  it('does not import or export provider implementation code', () => {
    const shim = readFileSync(
      new URL('../broker/index.ts', import.meta.url),
      'utf8',
    );
    const manifest = readFileSync(
      new URL('../../package.json', import.meta.url),
      'utf8',
    );
    expect(shim).not.toContain('token-broker-providers');
    expect(shim).not.toContain('OAuth2BrokerProvider');
    expect(shim).not.toContain('GitHubCredentialExchangeAdapter');
    expect(manifest).not.toContain('token-broker-providers');
  });
});
