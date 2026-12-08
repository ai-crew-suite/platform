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
import {
  CapabilityResponseCache,
  type CapabilityResponseCacheScope,
} from '../capability-response-cache.js';

const baseScope: CapabilityResponseCacheScope = {
  tenantRef: 'tenant-a',
  principalOrServiceScope: 'user:alice',
  connectionId: 'connection-a',
  capabilityId: 'github.issue.read',
  capabilityVersion: 'v1',
  effect: 'read',
};

describe('CapabilityResponseCache', () => {
  it('does not share entries across tenants, principals, connections, or versions', () => {
    const cache = new CapabilityResponseCache();
    cache.set(baseScope, { issue: 1 }, { title: 'safe' });

    expect(cache.get(baseScope, { issue: 1 })).toEqual({ title: 'safe' });
    expect(cache.get({ ...baseScope, tenantRef: 'tenant-b' }, { issue: 1 })).toBeUndefined();
    expect(cache.get({ ...baseScope, principalOrServiceScope: 'user:bob' }, { issue: 1 }))
      .toBeUndefined();
    expect(cache.get({ ...baseScope, connectionId: 'connection-b' }, { issue: 1 }))
      .toBeUndefined();
    expect(cache.get({ ...baseScope, capabilityVersion: 'v2' }, { issue: 1 }))
      .toBeUndefined();
  });

  it('invalidates revoked connections and refuses writes or regulated results', () => {
    const cache = new CapabilityResponseCache();
    cache.set(baseScope, {}, { title: 'safe' });
    cache.invalidateConnection('tenant-a', 'connection-a');
    expect(cache.get(baseScope, {})).toBeUndefined();

    expect(() => cache.set(
      { ...baseScope, effect: 'write' },
      {},
      { title: 'unsafe' },
    )).toThrow('CAPABILITY_RESPONSE_CACHE_SCOPE_INVALID');
    expect(() => cache.set(
      { ...baseScope, dataClass: 'regulated' },
      {},
      { title: 'regulated' },
    )).toThrow('CAPABILITY_RESPONSE_CACHE_SCOPE_INVALID');
  });

  it('honors expiry and zero-second TTL without storing responses', () => {
    let now = 100;
    const cache = new CapabilityResponseCache(10, () => now);
    cache.set(baseScope, {}, { title: 'safe' });
    now += 10;
    expect(cache.get(baseScope, {})).toBeUndefined();
    const disabled = new CapabilityResponseCache(0, () => now);
    disabled.set(baseScope, {}, { title: 'safe' });
    expect(disabled.get(baseScope, {})).toBeUndefined();
  });
});
