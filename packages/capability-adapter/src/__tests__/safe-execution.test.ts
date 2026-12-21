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
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSecretEnvelope } from '@ai-crew-suite/workflow-core';
import type { ArtifactSink } from '@ai-crew-suite/workflow-core';
import {
  fetchWithEnvelope,
  GovernedHttpConnector,
  SafeProcessGroupRunner,
} from '../safe-execution.js';

const network = vi.hoisted(() => ({
  lookup: vi.fn(),
  httpsRequest: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({
  lookup: network.lookup,
}));

vi.mock('node:https', () => ({
  request: network.httpsRequest,
}));

class MockClientRequest extends EventEmitter {
  public constructor(
    private readonly onEnd: () => void,
  ) {
    super();
  }

  public write(): boolean {
    return true;
  }

  public end(): this {
    queueMicrotask(this.onEnd);
    return this;
  }

  public destroy(error?: Error): this {
    if (error) queueMicrotask(() => this.emit('error', error));
    return this;
  }
}

class MockServerResponse extends EventEmitter {
  public readonly statusCode: number;
  public readonly headers: Readonly<Record<string, string>>;

  public constructor(
    statusCode: number,
    headers: Readonly<Record<string, string>> = {},
  ) {
    super();
    this.statusCode = statusCode;
    this.headers = headers;
  }

  public resume(): this {
    return this;
  }
}

function authorizationPresent(options: unknown): boolean {
  if (
    options === null ||
    typeof options !== 'object' ||
    !('headers' in options)
  ) {
    return false;
  }
  const headers = options.headers;
  if (headers === null || typeof headers !== 'object') return false;
  return Reflect.ownKeys(headers).some(
    name => typeof name === 'string' && name.toLowerCase() === 'authorization',
  );
}

function installHttpsResponse(
  statusCode: number,
  body = '{"ok":true}',
  headers: Readonly<Record<string, string>> = {
    'content-type': 'application/json',
  },
): boolean[] {
  const authorizationHeaders: boolean[] = [];
  network.httpsRequest.mockImplementation(
    (_url: unknown, options: unknown) => {
      authorizationHeaders.push(authorizationPresent(options));
      const request = new MockClientRequest(() => {
        const response = new MockServerResponse(statusCode, headers);
        queueMicrotask(() => {
          request.emit('response', response);
          if (body.length > 0) response.emit('data', Buffer.from(body));
          response.emit('end');
        });
      });
      return request;
    },
  );
  return authorizationHeaders;
}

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

function envelope(
  origin = 'https://example.test',
  expiresAt = new Date('2035-01-01T00:00:00.000Z'),
) {
  return createSecretEnvelope(
    'lease-p2',
    origin,
    expiresAt,
    'TOKEN-CANARY',
  );
}

function productionTypeScriptFiles(directory: URL): readonly URL[] {
  const files: URL[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, directory);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') {
        files.push(...productionTypeScriptFiles(child));
      }
    } else if (entry.name.endsWith('.ts')) {
      files.push(child);
    }
  }
  return files;
}

async function decodeBoolean(response: Response): Promise<boolean> {
  const value: unknown = await response.json();
  if (
    value === null ||
    typeof value !== 'object' ||
    !('ok' in value) ||
    value.ok !== true
  ) {
    throw new Error('invalid response');
  }
  return true;
}

beforeEach(() => {
  network.lookup.mockReset();
  network.httpsRequest.mockReset();
  network.lookup.mockResolvedValue([
    { address: '8.8.8.8', family: 4 },
  ]);
});

describe('GovernedHttpConnector and fetchWithEnvelope', () => {
  it('keeps one production privileged consumer', () => {
    const adapterSources = productionTypeScriptFiles(
      new URL('../', import.meta.url),
    );
    const workerSources = productionTypeScriptFiles(
      new URL('../../../../apps/execution-worker/src/', import.meta.url),
    );
    const calls = (path: URL): number =>
      readFileSync(path, 'utf8').match(/\bconsumeSecretEnvelope\s*\(/g)?.length ?? 0;
    const safeExecution = adapterSources.find(
      path => path.pathname.endsWith('/safe-execution.ts'),
    );
    if (safeExecution === undefined) {
      throw new Error('safe-execution.ts was not found');
    }
    expect(calls(safeExecution)).toBe(1);
    expect(adapterSources
      .filter(path => path !== safeExecution)
      .reduce((total, path) => total + calls(path), 0)).toBe(0);
    expect(workerSources.reduce(
      (total, path) => total + calls(path),
      0,
    )).toBe(0);
  });

  it('attaches an authenticated HTTPS header only after destination checks', async () => {
    const authorizationHeaders = installHttpsResponse(200);
    const result = await fetchWithEnvelope(envelope(), {
      url: 'https://example.test/resource',
      init: { method: 'GET', redirect: 'error' },
      decode: decodeBoolean,
    });

    expect(result).toBe(true);
    expect(network.lookup).toHaveBeenCalledTimes(1);
    expect(network.httpsRequest).toHaveBeenCalledTimes(1);
    expect(authorizationHeaders).toEqual([true]);
  });

  it.each([
    'https://user@example.test/resource',
    'https://example.test@evil.test/resource',
    'https://user%40name@example.test/resource',
  ])('rejects authority userinfo in %s before DNS', async url => {
    await expect(fetchWithEnvelope(envelope(), {
      url,
      init: {},
      decode: decodeBoolean,
    })).rejects.toThrow('EGRESS_USERINFO_NOT_ALLOWED');
    expect(network.lookup).not.toHaveBeenCalled();
    expect(network.httpsRequest).not.toHaveBeenCalled();
  });

  it.each([
    'http://example.test/resource',
    'https://other.test/resource',
    'https://example.test:8443/resource',
  ])('rejects the exact destination mismatch %s', async url => {
    await expect(fetchWithEnvelope(envelope(), {
      url,
      init: {},
      decode: decodeBoolean,
    })).rejects.toThrow('EGRESS_DESTINATION_NOT_ALLOWED');
    expect(network.lookup).not.toHaveBeenCalled();
    expect(network.httpsRequest).not.toHaveBeenCalled();
  });

  it('rejects caller credential headers and redirect requests', async () => {
    const redirectModes: readonly NonNullable<RequestInit['redirect']>[] = [
      'follow',
    ];
    const redirectMode = redirectModes.find(value => value === 'follow');
    if (redirectMode === undefined) {
      throw new Error('redirect fixture unavailable');
    }
    await expect(fetchWithEnvelope(envelope(), {
      url: 'https://example.test/resource',
      init: {
        headers: { Cookie: 'credential-value' },
      },
      decode: decodeBoolean,
    })).rejects.toThrow('EGRESS_DESTINATION_NOT_ALLOWED');
    await expect(fetchWithEnvelope(envelope(), {
      url: 'https://example.test/resource',
      init: { redirect: redirectMode },
      decode: decodeBoolean,
    })).rejects.toThrow('EGRESS_REDIRECT_BLOCKED');
    expect(network.lookup).not.toHaveBeenCalled();
  });

  it.each([302, 307])('rejects same-origin redirect %s after one dispatch', async status => {
    installHttpsResponse(status, '', {
      location: 'https://example.test/next',
    });
    await expect(fetchWithEnvelope(envelope(), {
      url: 'https://example.test/start',
      init: { redirect: 'error' },
      decode: decodeBoolean,
    })).rejects.toThrow('EGRESS_REDIRECT_BLOCKED');
    expect(network.lookup).toHaveBeenCalledTimes(1);
    expect(network.httpsRequest).toHaveBeenCalledTimes(1);
  });

  it('never dispatches or forwards a credential to a cross-origin redirect', async () => {
    const authorizationHeaders = installHttpsResponse(302, '', {
      location: 'https://evil.test/next',
    });
    await expect(fetchWithEnvelope(envelope(), {
      url: 'https://example.test/start',
      init: { redirect: 'error' },
      decode: decodeBoolean,
    })).rejects.toThrow('EGRESS_REDIRECT_BLOCKED');
    expect(network.lookup).toHaveBeenCalledTimes(1);
    expect(network.httpsRequest).toHaveBeenCalledTimes(1);
    expect(authorizationHeaders).toEqual([true]);
  });

  it.each([
    '169.254.169.254',
    '127.0.0.1',
    '10.1.2.3',
    '172.16.1.1',
    '192.168.1.1',
    '::1',
    'fc00::1',
    'fe80::1',
  ])('blocks private DNS answer %s', async address => {
    network.lookup.mockResolvedValue([{ address, family: address.includes(':') ? 6 : 4 }]);
    const connector = new GovernedHttpConnector({
      allowedOrigins: ['https://example.test'],
      strictRedact: text => text,
    });
    await expect(connector.request({
      url: 'https://example.test/metadata',
      signal: new AbortController().signal,
    })).rejects.toThrow('EGRESS_PRIVATE_ADDRESS_BLOCKED');
    expect(network.httpsRequest).not.toHaveBeenCalled();
  });

  it('rejects a mixed public and private DNS result', async () => {
    network.lookup.mockResolvedValue([
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    const connector = new GovernedHttpConnector({
      allowedOrigins: ['https://example.test'],
      strictRedact: text => text,
    });
    await expect(connector.request({
      url: 'https://example.test/resource',
      signal: new AbortController().signal,
    })).rejects.toThrow('EGRESS_PRIVATE_ADDRESS_BLOCKED');
    expect(network.httpsRequest).not.toHaveBeenCalled();
  });

  it('admits only an exact loopback private origin', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (address === null || typeof address !== 'object') {
        throw new Error('server address unavailable');
      }
      const origin = `http://127.0.0.1:${address.port}`;
      network.lookup.mockResolvedValue([
        { address: '127.0.0.1', family: 4 },
      ]);
      const connector = new GovernedHttpConnector({
        allowedOrigins: [origin],
        permittedPrivateOrigins: [origin],
        strictRedact: text => text,
        lookup: network.lookup,
      });
      await expect(connector.request({
        url: `${origin}/resource`,
        signal: new AbortController().signal,
      })).resolves.toMatchObject({ statusCode: 200, body: '{"ok":true}' });

      await expect(connector.request({
        url: `http://127.0.0.1:${address.port + 1}/resource`,
        signal: new AbortController().signal,
      })).rejects.toThrow('EGRESS_DESTINATION_NOT_ALLOWED');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
  });

  it('rejects non-loopback HTTP and expired envelopes before dispatch', async () => {
    expect(() => new GovernedHttpConnector({
      allowedOrigins: ['http://10.1.2.3'],
      permittedPrivateOrigins: ['http://10.1.2.3'],
      strictRedact: text => text,
    })).toThrow('EGRESS_DESTINATION_NOT_ALLOWED');

    await expect(fetchWithEnvelope(
      envelope('https://example.test', new Date('2000-01-01T00:00:00.000Z')),
      {
        url: 'https://example.test/resource',
        init: {},
        decode: decodeBoolean,
      },
    )).rejects.toThrow('EGRESS_DESTINATION_NOT_ALLOWED');
    expect(network.lookup).not.toHaveBeenCalled();
    expect(network.httpsRequest).not.toHaveBeenCalled();
  });

  it('sanitizes socket and decoder failures', async () => {
    network.httpsRequest.mockImplementation(
      () => {
        const request = new MockClientRequest(() => {
          queueMicrotask(() => request.emit(
            'error',
            new Error('TOKEN-CANARY Authorization: Bearer'),
          ));
        });
        return request;
      },
    );
    await expect(fetchWithEnvelope(envelope(), {
      url: 'https://example.test/socket',
      init: {},
      decode: decodeBoolean,
    })).rejects.toSatisfy(error =>
      error instanceof Error &&
      !String(error).includes('TOKEN-CANARY') &&
      !String(error).includes('Authorization'),
    );

    installHttpsResponse(200);
    await expect(fetchWithEnvelope(envelope(), {
      url: 'https://example.test/decode',
      init: {},
      decode: async () => {
        throw new Error('TOKEN-CANARY Authorization: Bearer');
      },
    })).rejects.toThrow('EGRESS_RESPONSE_DECODE_FAILED');
  });
});

describe('SafeProcessGroupRunner', () => {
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
    const stored = Buffer.from(artifacts[0] ?? new Uint8Array()).toString();
    expect(stored).toContain('[REDACTED:SECRET]');
    expect(stored).toContain('noninteractive');
    expect(stored).not.toContain('SECRET-ABC');
  });

  it('rejects credential-shaped environment variables and arguments', async () => {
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

    await expect(Reflect.apply(runner.run.bind(runner), runner, [{
      command: process.execPath,
      args: [envelope()],
      cwd: process.cwd(),
      tenantRef: 'tenant-a',
      runId: 'run-a',
      timeoutMs: 1_000,
      signal: new AbortController().signal,
    }])).rejects.toThrow('Process request contains credential material');
  });
});
