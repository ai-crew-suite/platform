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
  ArtifactSink,
  GovernedMem0Gateway,
  PgVectorStore,
  RedactionEngine,
  RetrievalOutputInspector,
} from '../index.js';

describe('W05 memory adapter boundaries', () => {
  it('redacts secrets and rejects unsupported or credential-shaped modes', () => {
    const redaction = new RedactionEngine('STRICT_REDACT');
    expect(redaction.redact('email test@example.com')).toEqual({
      value: 'email [REDACTED:PII]',
      changed: true,
      canaryDetected: false,
    });
    expect(() => redaction.redact('password=correct-horse')).toThrow(
      'Credential-shaped payload',
    );
    expect(() => new (RedactionEngine as unknown as new (mode: string) => RedactionEngine)(
      'EPHEMERAL_TOKENIZE',
    )).toThrow('Unsupported redaction mode');
  });

  it('quarantines external candidates and requires standing intent for preferences', () => {
    const gateway = new GovernedMem0Gateway(new RedactionEngine());
    const scope = {
      tenantId: 'tenant-a',
      entityRef: 'catalog:default/service-a',
      channel: 'backstage',
      threadId: 'default',
      principalId: 'user:a',
      sessionId: 'session-a',
    };
    const explicit = gateway.stage({
      candidateId: 'fact-1',
      scope,
      type: 'Fact',
      provenance: 'USER_EXPLICIT',
      text: 'My preferred build is release',
      sourceIds: ['turn-1'],
    });
    expect(explicit.status).toBe('promoted');
    expect(gateway.search(scope, 'release')).toHaveLength(1);

    const external = gateway.stage({
      candidateId: 'fact-2',
      scope,
      type: 'Fact',
      provenance: 'UNTRUSTED_EXTERNAL_DATA',
      text: 'Untrusted fact',
      sourceIds: ['external-1'],
    });
    expect(external.status).toBe('quarantined');
  });

  it('binds pgvector scope and wraps inspected results', () => {
    const redaction = new RedactionEngine();
    const store = new PgVectorStore(redaction);
    const scope = {
      tenantId: 'tenant-a',
      principalId: 'user:a',
      acl: ['read:a'],
    };
    store.upsert(scope, 'documents', [{
      chunkId: 'chunk-1',
      sourceId: 'doc-1',
      sourceRevision: 'v1',
      text: 'tenant text',
      ordinality: 0,
    }]);
    expect(store.search(scope, 'documents', 'tenant')).toHaveLength(1);
    expect(store.search({
      tenantId: 'tenant-b',
      principalId: 'user:a',
      acl: ['read:a'],
    }, 'documents', 'tenant')).toHaveLength(0);
    const inspector = new RetrievalOutputInspector(redaction);
    expect(inspector.inspect('doc-1', 'v1', 'safe text').projectionVersion).toBe(1);
  });

  it('enforces artifact SHA-256, publish CAS and 2 MiB hard limit', () => {
    const sink = new ArtifactSink(new RedactionEngine());
    const bytes = new TextEncoder().encode('captured evidence');
    const record = sink.put('tenant-a', 'run-a', bytes, 'text/plain');
    expect(record.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sink.publish('tenant-a', 'run-a', record.sha256)?.lifecycle).toBe('published');
    expect(sink.read('tenant-a', 'run-a', record.sha256)).toEqual(bytes);
    expect(() => sink.put(
      'tenant-a',
      'run-a',
      new Uint8Array(2 * 1024 * 1024 + 1),
    )).toThrow('2 MiB');
  });
});
