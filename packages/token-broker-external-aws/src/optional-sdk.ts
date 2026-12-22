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
import type { FrozenAwsExternalBrokerConfig } from './config.js';
import type {
  AwsSecretsManagerRequest,
  AwsSecretsManagerSecretProjection,
  AwsSecretsManagerTransport,
} from './secrets-manager-client.js';

const OPTIONAL_PEER_PACKAGE = '@aws-sdk/client-secrets-manager';
const OPTIONAL_PEER_GUIDANCE =
  'yarn add @aws-sdk/client-secrets-manager';

/** Injectable loader used to resolve the optional Secrets Manager SDK. */
export type AwsSecretsManagerSdkLoader = () => Promise<unknown>;

class OptionalPeerMissingError extends Error {
  public readonly code = 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING';
  public readonly missingPeerPackage = OPTIONAL_PEER_PACKAGE;
  public readonly installGuidance = OPTIONAL_PEER_GUIDANCE;

  public constructor() {
    super('EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING');
    this.name = 'ExternalAdapterOptionalPeerMissingError';
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultLoader(): Promise<unknown> {
  const packageName = OPTIONAL_PEER_PACKAGE;
  return import(packageName);
}

function optionalPeerMissing(): never {
  throw new OptionalPeerMissingError();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function secretProjection(
  value: unknown,
): AwsSecretsManagerSecretProjection {
  if (!isRecord(value)) optionalPeerMissing();
  const secretString = optionalString(value['SecretString']);
  const binaryValue = value['SecretBinary'];
  const secretBinary = binaryValue instanceof Uint8Array
    ? new Uint8Array(binaryValue)
    : undefined;
  if (
    (secretString === undefined && secretBinary === undefined) ||
    (secretString !== undefined && secretBinary !== undefined) ||
    (binaryValue !== undefined && secretBinary === undefined)
  ) {
    return Object.freeze({ status: 'secret' });
  }
  const secretArn = optionalString(value['ARN']);
  const name = optionalString(value['Name']);
  return Object.freeze({
    status: 'secret',
    ...(secretArn === undefined ? {} : { secretArn }),
    ...(name === undefined ? {} : { name }),
    ...(secretString === undefined ? {} : { secretString }),
    ...(secretBinary === undefined ? {} : { secretBinary }),
  });
}

class SdkTransport implements AwsSecretsManagerTransport {
  public constructor(
    private readonly client: object,
    private readonly send: Function,
    private readonly command: Function,
  ) {}

  public async getSecretValue(
    request: AwsSecretsManagerRequest,
  ): Promise<AwsSecretsManagerSecretProjection> {
    const command = Reflect.construct(this.command, [{
      SecretId: request.secretId,
    }]);
    const output = await Reflect.apply(
      this.send,
      this.client,
      [command, { abortSignal: request.signal }],
    );
    return secretProjection(output);
  }
}

/**
 * Loads and narrows the optional SDK without a static type or runtime import.
 *
 * Any SDK-resolution or module-shape failure is converted to the one
 * actionable peer-missing classification.
 */
export async function loadAwsSecretsManagerTransport(
  config: FrozenAwsExternalBrokerConfig,
): Promise<AwsSecretsManagerTransport> {
  if (config.transport !== undefined) return config.transport;
  const loader = config.sdkLoader ?? defaultLoader;
  let moduleValue: unknown;
  try {
    moduleValue = await loader();
  } catch {
    return optionalPeerMissing();
  }
  if (!isRecord(moduleValue)) return optionalPeerMissing();
  const clientConstructor = moduleValue['SecretsManagerClient'];
  const commandConstructor = moduleValue['GetSecretValueCommand'];
  if (
    typeof clientConstructor !== 'function' ||
    typeof commandConstructor !== 'function'
  ) {
    return optionalPeerMissing();
  }
  let client: unknown;
  try {
    client = Reflect.construct(clientConstructor, [{
      region: config.region,
      endpoint: config.endpoint,
      maxAttempts: config.maxAttempts,
    }]);
  } catch {
    return optionalPeerMissing();
  }
  if (!isRecord(client)) return optionalPeerMissing();
  const send = client['send'];
  if (typeof send !== 'function') return optionalPeerMissing();
  return Object.freeze(new SdkTransport(client, send, commandConstructor));
}

/** Exact optional peer package named by startup diagnostics. */
export function awsSecretsManagerPeerPackage(): string {
  return OPTIONAL_PEER_PACKAGE;
}

/** Exact actionable install command named by startup diagnostics. */
export function awsSecretsManagerPeerInstallGuidance(): string {
  return OPTIONAL_PEER_GUIDANCE;
}
