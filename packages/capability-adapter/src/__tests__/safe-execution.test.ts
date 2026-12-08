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
import type { ArtifactSink } from '@ai-crew-suite/workflow-core';
import {
  GovernedHttpConnector,
  SafeProcessGroupRunner,
} from '../safe-execution.js';

function artifactSink(stored: Uint8Array[]): ArtifactSink {
  return {
    put: async input => {
      stored.push(input.bytes);
      return {
        sha256: input.sha256,
        byteLength: input.byteLength,
        tenantRef: input.tenantRef,
        runId: input.runId,
        contentType: input.contentType,
      };
    },
    getMetadata: async () => undefined,
    read: async () => new Uint8Array(),
  };
}

describe('safe execution drivers', () => {
  it('blocks private-IP destinations before connecting', async () => {
    const connector = new GovernedHttpConnector({
      allowedOrigins: ['https://127.0.0.1'],
      strictRedact: text => text,
    });

    await expect(connector.request({
      url: 'https://127.0.0.1/metadata',
      signal: new AbortController().signal,
    })).rejects.toThrow('EGRESS_PRIVATE_ADDRESS_BLOCKED');
  });

  it('uses a non-interactive process environment and redacts bounded artifact logs', async () => {
    const artifacts: Uint8Array[] = [];
    const runner = new SafeProcessGroupRunner(
      artifactSink(artifacts),
      text => text.replace(/SECRET-[A-Z]+/g, '[REDACTED:SECRET]'),
      64,
      128,
    );
    const result = await runner.run({
      command: process.execPath,
      args: [
        '-e',
        "process.stdout.write('START' + 'x'.repeat(300) + 'END SECRET-ABC ' + process.env.CI + ' ' + process.env.GIT_EDITOR + ' ' + process.env.DEBIAN_FRONTEND)",
      ],
      cwd: process.cwd(),
      tenantRef: 'tenant-a',
      runId: 'run-a',
      timeoutMs: 2_000,
      signal: new AbortController().signal,
    });

    expect(result.exitCode).toBe(0);
    expect(result.logArtifact).toBeDefined();
    expect(artifacts).toHaveLength(1);
    expect(Buffer.from(artifacts[0]!).toString()).toContain('[REDACTED:SECRET]');
    expect(Buffer.from(artifacts[0]!).toString()).toContain('noninteractive');
    expect(Buffer.from(artifacts[0]!).toString()).not.toContain('SECRET-ABC');
  });

  it('rejects credential-shaped environment variables', async () => {
    const runner = new SafeProcessGroupRunner(
      artifactSink([]),
      text => text,
    );

    await expect(runner.run({
      command: process.execPath,
      args: ['-e', ''],
      cwd: process.cwd(),
      tenantRef: 'tenant-a',
      runId: 'run-a',
      timeoutMs: 1_000,
      signal: new AbortController().signal,
      env: { GITHUB_TOKEN: 'must-not-inherit' },
    })).rejects.toThrow('Process environment contains an unapproved variable');
  });
});
