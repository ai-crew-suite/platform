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
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { spawn } from 'node:child_process';
import type { OutgoingHttpHeaders } from 'node:http';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import type { ArtifactRef, ArtifactSink } from '@ai-crew-suite/workflow-core';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);
const ALLOWED_PROCESS_ENVIRONMENT = new Set([
  'PATH',
  'LANG',
  'LC_ALL',
  'TMPDIR',
]);

/** Result of a governed HTTP request after irreversible response scrubbing. */
export interface GovernedHttpResponse {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly body: string;
  readonly finalOrigin: string;
}

/** Request shape accepted by the central egress connector. */
export interface GovernedHttpRequest {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly credentialOrigin?: string;
  readonly signal: AbortSignal;
}

/** Options for the central, origin-bound HTTPS connector. */
export interface GovernedHttpConnectorOptions {
  readonly allowedOrigins: readonly string[];
  readonly strictRedact: (body: string) => string;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
}

function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const octets = address.split('.').map(Number);
    const [a, b, c] = octets as [number, number, number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113);
  }
  if (family !== 6) {
    return true;
  }
  const normalized = address.toLowerCase();
  return normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb') ||
    normalized.startsWith('::ffff:');
}

function validateHttpsUrl(rawUrl: string, allowedOrigins: ReadonlySet<string>): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new TypeError('EGRESS_INVALID_URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    !allowedOrigins.has(url.origin)
  ) {
    throw new TypeError('EGRESS_DESTINATION_NOT_ALLOWED');
  }
  return url;
}

async function resolvePublicAddress(hostname: string): Promise<{ address: string; family: number }> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0 || records.some(record => isPrivateAddress(record.address))) {
    throw new TypeError('EGRESS_PRIVATE_ADDRESS_BLOCKED');
  }
  const selected = records[0];
  if (!selected) {
    throw new TypeError('EGRESS_DNS_RESOLUTION_FAILED');
  }
  return { address: selected.address, family: selected.family };
}

function readResponse(
  request: ReturnType<typeof httpsRequest>,
  options: {
    readonly maxResponseBytes: number;
    readonly signal: AbortSignal;
  },
): Promise<{ statusCode: number; headers: GovernedHttpResponse['headers']; body: Buffer }> {
  return new Promise((resolve, reject) => {
    request.once('error', reject);
    request.once('response', response => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      response.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += bytes.byteLength;
        if (totalBytes > options.maxResponseBytes) {
          request.destroy(new RangeError('EGRESS_RESPONSE_TOO_LARGE'));
          return;
        }
        chunks.push(bytes);
      });
      response.once('error', reject);
      response.once('end', () => {
        if (options.signal.aborted) {
          reject(new DOMException('The operation was aborted', 'AbortError'));
          return;
        }
        resolve({
          statusCode: response.statusCode ?? 0,
          headers: Object.fromEntries(
            Object.entries(response.headers).filter(
              ([name]) => name.toLowerCase() !== 'set-cookie',
            ),
          ),
          body: Buffer.concat(chunks),
        });
      });
    });
  });
}

/** Performs bounded HTTPS requests with DNS/IP, redirect and credential-origin checks. */
export class GovernedHttpConnector {
  private readonly allowedOrigins: ReadonlySet<string>;

  public constructor(private readonly options: GovernedHttpConnectorOptions) {
    if (options.allowedOrigins.length === 0) {
      throw new TypeError('At least one governed HTTP origin is required');
    }
    if (typeof options.strictRedact !== 'function') {
      throw new TypeError('A STRICT_REDACT function is required');
    }
    if (
      options.maxResponseBytes !== undefined &&
      (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes <= 0)
    ) {
      throw new RangeError('maxResponseBytes must be a positive safe integer');
    }
    if (
      options.maxRedirects !== undefined &&
      (!Number.isSafeInteger(options.maxRedirects) ||
        options.maxRedirects < 0 ||
        options.maxRedirects > 10)
    ) {
      throw new RangeError('maxRedirects must be between zero and ten');
    }
    this.allowedOrigins = new Set(options.allowedOrigins.map(origin => {
      const normalized = new URL(origin);
      if (normalized.protocol !== 'https:' || normalized.origin !== origin) {
        throw new TypeError('Governed origins must be canonical HTTPS origins');
      }
      return normalized.origin;
    }));
  }

  /** Executes a request, checking every redirect before dispatch and scrubbing its body. */
  public async request(input: GovernedHttpRequest): Promise<GovernedHttpResponse> {
    if (!(input.signal instanceof AbortSignal)) {
      throw new TypeError('A non-null AbortSignal is required');
    }
    let url = validateHttpsUrl(input.url, this.allowedOrigins);
    if (input.credentialOrigin !== undefined && input.credentialOrigin !== url.origin) {
      throw new TypeError('EGRESS_CREDENTIAL_DESTINATION_MISMATCH');
    }
    const maxRedirects = this.options.maxRedirects ?? 5;
    const headers: OutgoingHttpHeaders = { ...input.headers };
    if (Object.keys(headers).some(name =>
      name.toLowerCase() === 'host' || name.toLowerCase() === ':authority',
    )) {
      throw new TypeError('EGRESS_HOST_HEADER_OVERRIDE');
    }

    for (let redirects = 0; ; redirects += 1) {
      if (input.signal.aborted) {
        throw new DOMException('The operation was aborted', 'AbortError');
      }
      const address = await resolvePublicAddress(url.hostname);
      const pinnedLookup: LookupFunction = (_hostname, lookupOptions, callback) => {
        if (lookupOptions?.all) {
          callback(null, [address]);
        } else {
          callback(null, address.address, address.family);
        }
      };
      const req = httpsRequest(url, {
        method: input.method ?? 'GET',
        headers,
        lookup: pinnedLookup,
        signal: input.signal,
      });
      if (input.body !== undefined) {
        const redactedBody = this.options.strictRedact(input.body);
        if (typeof redactedBody !== 'string') {
          throw new TypeError('STRICT_REDACT must return a string');
        }
        req.write(redactedBody);
      }
      req.end();
      const response = await readResponse(req, {
        maxResponseBytes: this.options.maxResponseBytes ?? 2 * 1024 * 1024,
        signal: input.signal,
      });
      const location = response.headers['location'];
      if (REDIRECT_STATUSES.has(response.statusCode) && typeof location === 'string') {
        if (!['GET', 'HEAD'].includes((input.method ?? 'GET').toUpperCase())) {
          throw new TypeError('EGRESS_REDIRECT_MUTATION_BLOCKED');
        }
        if (redirects >= maxRedirects) {
          throw new TypeError('EGRESS_TOO_MANY_REDIRECTS');
        }
        const nextUrl = validateHttpsUrl(new URL(location, url).toString(), this.allowedOrigins);
        if (input.credentialOrigin !== undefined && nextUrl.origin !== input.credentialOrigin) {
          throw new TypeError('EGRESS_CREDENTIAL_ORIGIN_REDIRECT');
        }
        if (nextUrl.origin !== url.origin) {
          for (const headerName of Object.keys(headers)) {
            if (SENSITIVE_HEADERS.has(headerName.toLowerCase())) {
              delete headers[headerName];
            }
          }
        }
        url = nextUrl;
        continue;
      }
      const contentType = response.headers['content-type'];
      const normalizedContentType = typeof contentType === 'string'
        ? contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
        : '';
      if (
        !normalizedContentType.startsWith('text/') &&
        normalizedContentType !== 'application/json' &&
        !normalizedContentType.endsWith('+json') &&
        normalizedContentType !== 'application/xml' &&
        !normalizedContentType.endsWith('+xml')
      ) {
        throw new TypeError('EGRESS_UNSUPPORTED_CONTENT_TYPE');
      }
      const unsanitized = new TextDecoder('utf-8', { fatal: true }).decode(response.body);
      const body = this.options.strictRedact(unsanitized);
      if (typeof body !== 'string') {
        throw new TypeError('STRICT_REDACT must return a string');
      }
      return {
        statusCode: response.statusCode,
        headers: response.headers['content-type'] === undefined
          ? {}
          : { 'content-type': response.headers['content-type'] },
        body,
        finalOrigin: url.origin,
      };
    }
  }
}

/** Run-scoped artifact destination for bounded delegated-process logs. */
export interface ProcessArtifactContext {
  readonly tenantRef: string;
  readonly runId: string;
}

/** Request to execute one non-interactive command in the delegated runner. */
export interface SafeProcessRequest extends ProcessArtifactContext {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

/** Bounded process result; oversized logs are claim-checked to ArtifactSink. */
export interface SafeProcessResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly logArtifact?: ArtifactRef;
}

class BoundedByteCapture {
  private chunks: Buffer[] = [];
  private byteLength = 0;
  private head = Buffer.alloc(0);
  private tail = Buffer.alloc(0);
  private truncated = false;

  public constructor(private readonly maxBytes: number) {}

  public append(chunk: Buffer | string): void {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.byteLength += bytes.byteLength;
    if (!this.truncated && this.byteLength <= this.maxBytes) {
      this.chunks.push(bytes);
      return;
    }

    const half = Math.floor(this.maxBytes / 2);
    if (!this.truncated) {
      const combined = Buffer.concat([...this.chunks, bytes]);
      this.head = Buffer.from(combined.subarray(0, half));
      this.tail = Buffer.from(combined.subarray(Math.max(half, combined.byteLength - half)));
      this.chunks = [];
      this.truncated = true;
      return;
    }
    this.tail = Buffer.from(Buffer.concat([this.tail, bytes]).subarray(-half));
  }

  public bytes(): Buffer {
    if (!this.truncated) {
      return Buffer.concat(this.chunks);
    }
    return Buffer.concat([
      this.head,
      Buffer.from('\n...[middle truncated]...\n'),
      this.tail,
    ]);
  }

  public get isTruncated(): boolean {
    return this.truncated;
  }
}

/** Safe process-group runner with non-interactive defaults and bounded teardown. */
export class SafeProcessGroupRunner {
  public constructor(
    private readonly artifactSink: ArtifactSink,
    private readonly strictRedact: (text: string) => string,
    private readonly maxInlineLogBytes = 32 * 1024,
    private readonly maxCapturedLogBytes = 4 * 1024 * 1024,
  ) {
    if (process.platform === 'win32') {
      throw new TypeError('SafeProcessGroupRunner requires POSIX process-group semantics');
    }
    if (maxInlineLogBytes <= 0 || maxCapturedLogBytes < Math.max(2, maxInlineLogBytes)) {
      throw new RangeError('Process log limits must be positive and ordered');
    }
  }

  /** Runs a command with closed stdin, bounded logs, and SIGTERM/SIGKILL escalation. */
  public async run(request: SafeProcessRequest): Promise<SafeProcessResult> {
    if (!request.signal) {
      throw new TypeError('A non-null AbortSignal is required');
    }
    if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs <= 0) {
      throw new RangeError('Process timeoutMs must be a positive safe integer');
    }
    if (request.signal.aborted) {
      throw new DOMException('Process execution was cancelled', 'AbortError');
    }
    if (Object.keys(request.env ?? {}).some(key => !ALLOWED_PROCESS_ENVIRONMENT.has(key))) {
      throw new TypeError('Process environment contains an unapproved variable');
    }
    const child = spawn(request.command, [...request.args], {
      cwd: request.cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        LANG: process.env['LANG'] ?? 'C',
        TMPDIR: process.env['TMPDIR'] ?? '/tmp',
        ...request.env,
        HOME: '/tmp/ai-crew-suite-runner',
        GIT_CONFIG_NOSYSTEM: 'true',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ASKPASS: '/bin/false',
        CI: 'true',
        GIT_EDITOR: 'true',
        DEBIAN_FRONTEND: 'noninteractive',
      },
    });
    const stdout = new BoundedByteCapture(this.maxCapturedLogBytes);
    const stderr = new BoundedByteCapture(this.maxCapturedLogBytes);
    child.stdout.on('data', chunk => stdout.append(chunk as Buffer | string));
    child.stderr.on('data', chunk => stderr.append(chunk as Buffer | string));

    const killGroup = (signal: NodeJS.Signals): void => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          if (typeof error !== 'object' || error === null || !('code' in error) ||
              (error as NodeJS.ErrnoException).code !== 'ESRCH') {
            terminationError = error;
          }
        }
      }
    };
    let timedOut = false;
    let cancelled = false;
    let stopping = false;
    let terminationError: unknown;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (stopping) {
        return;
      }
      stopping = true;
      killGroup('SIGTERM');
      forceKillTimer = setTimeout(() => killGroup('SIGKILL'), 5_000);
      forceKillTimer.unref();
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, request.timeoutMs);
    const onAbort = (): void => {
      cancelled = true;
      stop();
    };
    request.signal.addEventListener('abort', onAbort, { once: true });
    if (request.signal.aborted) {
      onAbort();
    }

    const result = await new Promise<{
      exitCode: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
    }).finally(() => {
      clearTimeout(timeout);
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
      }
      request.signal.removeEventListener('abort', onAbort);
    });
    if (cancelled) {
      throw new DOMException('Process execution was cancelled', 'AbortError');
    }
    if (timedOut) {
      throw new Error('PROCESS_TIMEOUT');
    }
    if (terminationError !== undefined) {
      throw new Error('PROCESS_GROUP_TERMINATION_FAILED', { cause: terminationError });
    }

    const capturedLog = Buffer.concat([
      Buffer.from('--- stdout ---\n'),
      stdout.bytes(),
      Buffer.from('\n--- stderr ---\n'),
      stderr.bytes(),
    ]);
    const strictLog = this.strictRedact(capturedLog.toString('utf8'));
    if (typeof strictLog !== 'string') {
      throw new TypeError('STRICT_REDACT must return a string');
    }
    const boundedLog = Buffer.from(strictLog);
    const truncated = this.middleOut(boundedLog, this.maxInlineLogBytes);
    let logArtifact: ArtifactRef | undefined;
    if (
      boundedLog.byteLength > this.maxInlineLogBytes ||
      stdout.isTruncated ||
      stderr.isTruncated
    ) {
      const digest = createHash('sha256').update(boundedLog).digest('hex');
      const artifact = await this.artifactSink.put({
        sha256: digest,
        byteLength: boundedLog.byteLength,
        tenantRef: request.tenantRef,
        runId: request.runId,
        contentType: 'text/plain; charset=utf-8',
        bytes: boundedLog,
      });
      if (
        artifact.sha256 !== digest ||
        artifact.byteLength !== boundedLog.byteLength ||
        artifact.tenantRef !== request.tenantRef ||
        artifact.runId !== request.runId
      ) {
        throw new TypeError('ARTIFACT_SINK_CLAIM_MISMATCH');
      }
      logArtifact = artifact;
    }
    const separator = Buffer.from('\n--- stderr ---\n').toString();
    const output = truncated.toString('utf8');
    const separatorIndex = output.indexOf(separator);
    return {
      ...result,
      stdout: separatorIndex < 0 ? output : output.slice(0, separatorIndex),
      stderr: separatorIndex < 0 ? '' : output.slice(separatorIndex + separator.length),
      ...(logArtifact === undefined ? {} : { logArtifact }),
    };
  }

  private middleOut(value: Buffer, maxBytes: number): Buffer {
    if (value.byteLength <= maxBytes) {
      return value;
    }
    const marker = Buffer.from('\n...[middle truncated; full log in ArtifactSink]...\n');
    const contentBudget = Math.max(0, maxBytes - marker.byteLength);
    const headSize = Math.ceil(contentBudget / 2);
    const tailSize = contentBudget - headSize;
    return Buffer.concat([
      value.subarray(0, headSize),
      marker,
      value.subarray(value.byteLength - tailSize),
    ]);
  }
}
