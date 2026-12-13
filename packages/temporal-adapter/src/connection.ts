/**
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
import type { ConnectionOptions as ClientConnectionOptions } from '@temporalio/client';

/** TLS or mTLS settings shared by the Temporal client and worker. */
export interface TemporalTlsConfig {
  readonly serverName?: string;
  readonly caCert?: Uint8Array | string;
  readonly clientCert?: Uint8Array | string;
  readonly clientKey?: Uint8Array | string;
  readonly certificateChain?: Uint8Array | string;
  readonly privateKey?: Uint8Array | string;
}

/** Standalone Temporal connection configuration. */
export interface TemporalConnectionConfig {
  readonly address: string;
  readonly namespace?: string;
  readonly tls?: boolean | TemporalTlsConfig;
  readonly allowInsecurePlaintext?: boolean;
  readonly caCert?: Uint8Array | string;
  readonly clientCert?: Uint8Array | string;
  readonly clientKey?: Uint8Array | string;
  readonly serverName?: string;
}

/** Validated immutable connection settings. */
export interface ValidatedTemporalConnection {
  readonly address: string;
  readonly namespace: string;
  readonly tls: TemporalTlsConfig | false;
}

/** Fails boot for contradictory or incomplete Temporal transport settings. */
export function validateTemporalConnectionConfig(
  config: TemporalConnectionConfig,
): ValidatedTemporalConnection {
  if (!config.address?.trim()) {
    throw new TypeError('TEMPORAL_ADDRESS is required');
  }
  const tlsOptions =
    typeof config.tls === 'object'
      ? { ...config.tls, caCert: config.tls.caCert ?? config.caCert,
          clientCert: config.tls.clientCert ?? config.tls.certificateChain ?? config.clientCert,
          clientKey: config.tls.clientKey ?? config.tls.privateKey ?? config.clientKey,
          serverName: config.tls.serverName ?? config.serverName }
      : config.tls === true
        ? { caCert: config.caCert, clientCert: config.clientCert, clientKey: config.clientKey,
            serverName: config.serverName }
        : config.tls === undefined
          ? false
          : false;

  if (tlsOptions === false) {
    if (config.allowInsecurePlaintext !== true) {
      throw new TypeError('Plaintext Temporal transport requires explicit allowInsecurePlaintext=true');
    }
    return Object.freeze({
      address: config.address,
      namespace: config.namespace?.trim() || 'default',
      tls: false,
    });
  }

  const cert = tlsOptions.clientCert;
  const key = tlsOptions.clientKey;
  if ((cert === undefined) !== (key === undefined)) {
    throw new TypeError('mTLS requires both clientCert and clientKey');
  }
  if (config.allowInsecurePlaintext === true) {
    throw new TypeError('Insecure plaintext allowlist conflicts with TLS configuration');
  }
  return Object.freeze({
    address: config.address,
    namespace: config.namespace?.trim() || 'default',
    tls: Object.freeze(tlsOptions),
  });
}

/** Builds the identical TLS settings consumed by the Temporal client. */
export function toClientConnectionOptions(
  validated: ValidatedTemporalConnection,
): ClientConnectionOptions {
  return {
    address: validated.address,
    tls: validated.tls === false ? false : {
      caCert: validated.tls.caCert,
      clientCert: validated.tls.clientCert,
      clientKey: validated.tls.clientKey,
    },
  } as unknown as ClientConnectionOptions;
}

/** Builds the identical TLS settings consumed by a native worker connection. */
export function toNativeConnectionOptions(
  validated: ValidatedTemporalConnection,
): Record<string, unknown> {
  return {
    address: validated.address,
    tls: validated.tls === false ? false : {
      caCert: validated.tls.caCert,
      clientCert: validated.tls.clientCert,
      clientKey: validated.tls.clientKey,
    },
  };
}
