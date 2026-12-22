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
import type { ParsedGcpExternalBrokerConfig } from './config.js';
import type {
  GcpAccessSecretVersionRequest,
  GcpSecretManagerCallOptions,
  GcpSecretManagerTransport,
} from './secrets-manager-client.js';

const OPTIONAL_PEER = '@google-cloud/secret-manager';
const INSTALL_GUIDANCE = 'yarn add @google-cloud/secret-manager';

/** A test/deployment seam that resolves the optional Secret Manager peer. */
export type GcpSecretManagerSdkLoader = () => Promise<unknown>;

/** Classified startup failure produced only when the optional peer cannot load. */
export class GcpOptionalPeerMissingError extends Error {
  public readonly code = 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING';
  public readonly missingPeerPackage = OPTIONAL_PEER;
  public readonly installGuidance = INSTALL_GUIDANCE;

  public constructor() {
    super(
      `EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING: install ${OPTIONAL_PEER} with ${INSTALL_GUIDANCE}`,
    );
    this.name = 'GcpOptionalPeerMissingError';
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function projectPayloadData(value: unknown): string | Uint8Array {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return new Uint8Array(value);
  throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:payload');
}

function projectTime(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (isRecord(value)) {
    const seconds = value['seconds'];
    const nanos = value['nanos'];
    if (
      (typeof seconds === 'number' || typeof seconds === 'string') &&
      /^-?[0-9]+$/u.test(String(seconds)) &&
      (nanos === undefined ||
        (typeof nanos === 'number' &&
          Number.isInteger(nanos) &&
          nanos >= 0 &&
          nanos < 1_000_000_000))
    ) {
      const wholeSeconds = Number(seconds);
      if (Number.isSafeInteger(wholeSeconds)) {
        const nanoseconds = typeof nanos === 'number' ? nanos : 0;
        return new Date(
          wholeSeconds * 1_000 + Math.floor(nanoseconds / 1_000_000),
        ).toISOString();
      }
    }
  }
  throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:expireTime');
}

function projectSdkResponse(value: unknown): Readonly<{
  name: string;
  payload: {
    readonly data: string | Uint8Array;
  };
  state?: string;
  expireTime?: string;
}> {
  if (!isRecord(value)) {
    throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:response');
  }
  const name = value['name'];
  const payload = value['payload'];
  if (typeof name !== 'string' || !isRecord(payload)) {
    throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:response');
  }
  const state = value['state'];
  const expireTime = projectTime(value['expireTime']);
  return Object.freeze({
    name,
    payload: Object.freeze({ data: projectPayloadData(payload['data']) }),
    ...(typeof state === 'string' ? { state } : {}),
    ...(expireTime === undefined ? {} : { expireTime }),
  });
}

async function loadDefaultSdk(): Promise<unknown> {
  const packageName = OPTIONAL_PEER;
  try {
    return await import(packageName);
  } catch {
    throw new GcpOptionalPeerMissingError();
  }
}

/**
 * Loads the optional peer and projects it to the adapter's one-operation
 * transport seam. No raw SDK response escapes this boundary.
 */
export async function loadGcpSecretManagerTransport(
  config: ParsedGcpExternalBrokerConfig,
  loader: GcpSecretManagerSdkLoader = loadDefaultSdk,
): Promise<GcpSecretManagerTransport> {
  let moduleValue: unknown;
  try {
    moduleValue = await loader();
  } catch {
    throw new GcpOptionalPeerMissingError();
  }
  if (!isRecord(moduleValue)) throw new GcpOptionalPeerMissingError();
  const constructor = moduleValue['SecretManagerServiceClient'];
  if (typeof constructor !== 'function') {
    throw new GcpOptionalPeerMissingError();
  }
  const client = Reflect.construct(constructor, [{
    apiEndpoint: config.endpointHost,
    fallback: false,
  }]);
  if (!isRecord(client)) throw new GcpOptionalPeerMissingError();
  const operation = client['accessSecretVersion'];
  if (typeof operation !== 'function') {
    throw new GcpOptionalPeerMissingError();
  }
  return Object.freeze({
    endpointOrigin: config.endpointOrigin,
    projectId: config.projectId,
    async accessSecretVersion(
      request: GcpAccessSecretVersionRequest,
      options: GcpSecretManagerCallOptions,
    ) {
      const response = await Reflect.apply(operation, client, [
        { name: request.name },
        {
          timeout: options.timeout,
          signal: options.signal,
          retry: null,
        },
      ]);
      const tupleValue: unknown = response;
      if (
        !Array.isArray(tupleValue) ||
        tupleValue.length < 1 ||
        options.signal.aborted
      ) {
        throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:response');
      }
      return projectSdkResponse(tupleValue[0]);
    },
  });
}
