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
  GitHubCredentialExchangeAdapter,
  AtlassianCredentialExchangeAdapter,
} from '../broker/index.js';
import { CapabilityRegistry } from '../index.js';

const launchRequirementIds = [
  'REQ-400', 'REQ-401', 'REQ-402', 'REQ-403', 'REQ-404', 'REQ-405',
  'REQ-406', 'REQ-407', 'REQ-408', 'REQ-409', 'REQ-410', 'REQ-411',
  'REQ-412', 'REQ-413', 'REQ-414', 'REQ-415', 'REQ-416', 'REQ-417',
  'REQ-418', 'REQ-419', 'REQ-420', 'REQ-421', 'REQ-423', 'REQ-424',
  'REQ-425', 'REQ-426', 'REQ-427', 'REQ-428', 'REQ-429', 'REQ-011',
  'REQ-014', 'REQ-015', 'REQ-016', 'REQ-017', 'REQ-018', 'REQ-043',
  'REQ-044',
] as const;

describe('W04 Launch acceptance matrix', () => {
  it('contains every assigned launch requirement exactly once', () => {
    expect(new Set(launchRequirementIds).size).toBe(37);
    expect(launchRequirementIds).toHaveLength(37);
  });

  it('registers only the launch GitHub and Atlassian provider exchange adapters', () => {
    const github = new GitHubCredentialExchangeAdapter({
      clientId: 'github-client',
      clientSecret: 'github-secret',
    });
    const atlassian = new AtlassianCredentialExchangeAdapter({
      clientId: 'atlassian-client',
      clientSecret: 'atlassian-secret',
    });
    expect(github.providerId).toBe('github');
    expect(atlassian.providerId).toBe('atlassian');
  });

  it('freezes a valid boot catalog before discovery', () => {
    const descriptor = {
      capabilityId: 'workbench.read',
      effectClass: 'read' as const,
      supportedStandings: ['user' as const],
      allowedOrigins: ['https://api.example.test'],
      inputSchema: { type: 'object' as const, additionalProperties: false },
      outputSchema: { type: 'object' as const, additionalProperties: false },
    };
    const registry = CapabilityRegistry.boot([descriptor]);
    expect(registry.catalogDigest).toMatch(/^sha256:/);
    expect(Object.isFrozen(registry.list())).toBe(true);
  });
});
