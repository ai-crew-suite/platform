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
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);
  return value;
}

const composePath = fileURLToPath(
  new URL('../../../../compose.yml', import.meta.url),
);
const compose = record(parse(readFileSync(composePath, 'utf8')), 'compose');
const services = record(compose['services'], 'services');
const networks = record(compose['networks'], 'networks');
const broker = record(services['token-broker'], 'token-broker service');
const repositoryPath = fileURLToPath(
  new URL('../../../../', import.meta.url),
);

describe('P11 broker Compose and readiness contract', () => {
  it('publishes no host ports and mounts no secret file by default', () => {
    for (const [name, value] of Object.entries(services)) {
      const service = record(value, name);
      expect(service).not.toHaveProperty('ports');
      const volumes = service['volumes'];
      if (Array.isArray(volumes)) {
        for (const volume of volumes) {
          const text = String(volume);
          expect(text).not.toContain('/run/secrets/');
          expect(text).not.toMatch(/\.(?:pem|key|p12)$/u);
        }
      }
    }
  });

  it('isolates the hardened broker profile on the internal network', () => {
    expect(broker['profiles']).toEqual(['broker']);
    expect(record(networks['broker-network'], 'broker network')['internal'])
      .toBe(true);
    expect(broker['networks']).toContain('broker-network');
    expect(record(broker['depends_on'], 'broker dependencies')).toHaveProperty(
      'pgvector.condition',
      'service_healthy',
    );
    expect(broker['cap_drop']).toEqual(['ALL']);
    expect(broker['security_opt']).toContain('no-new-privileges:true');
    expect(broker['read_only']).toBe(true);
  });

  it('uses internal DNS and the explicit development-insecure flag', () => {
    const examples = record(
      compose['x-broker-client-examples'],
      'broker client examples',
    );
    for (const name of ['platform-backend', 'execution-worker']) {
      expect(record(examples[name], name)).toEqual({
        baseUrl: 'http://token-broker:8085',
        allowInsecureHttpInDev: true,
      });
    }
    const environment = record(broker['environment'], 'broker environment');
    expect(environment['TOKEN_BROKER_HOST']).toBe('0.0.0.0');
    expect(environment['TOKEN_BROKER_PORT']).toBe('8085');
  });

  it('uses only non-secret local provider and KMS development setup', () => {
    const environment = record(broker['environment'], 'broker environment');
    expect(environment['TOKEN_BROKER_KMS_PROVIDER']).toBe('local-node');
    expect(environment['TOKEN_BROKER_ALLOW_LOCAL_KMS_IN_CONTAINER'])
      .toBe('true');
    const providerRaw = environment['TOKEN_BROKER_PROVIDER_INSTANCES_JSON'];
    if (typeof providerRaw !== 'string') {
      throw new TypeError('provider instance example is invalid');
    }
    const providers: unknown = JSON.parse(providerRaw);
    if (!Array.isArray(providers) || providers.length === 0) {
      throw new TypeError('provider instance example must be nonempty');
    }
    expect(providers[0]).toMatchObject({
      configKind: 'broker-custom',
      providerInstanceId: 'local-development',
      providerType: 'oauth2',
    });
    expect(String(environment['TOKEN_BROKER_PROVIDER_INSTANCES_JSON']))
      .not.toContain('clientSecret');
  });

  it('documents canonical envVar and secretFile examples without mounting them', () => {
    const examplesRoot = fileURLToPath(
      new URL('../../examples/', import.meta.url),
    );
    const sources = [
      'service-credential-seed.env-var.example.json',
      'service-credential-seed.secret-file.example.json',
    ].map(name => readFileSync(
      `${examplesRoot}${name}`,
      'utf8',
    ));
    expect(sources[0]).toContain('"kind": "envVar"');
    expect(sources[1]).toContain('"kind": "secretFile"');
    expect(JSON.stringify(broker['volumes'] ?? [])).not.toContain(
      'service-credential-seed',
    );
  });

  it('keeps runbooks and compliance framing consistent with implementation', () => {
    const operations = readFileSync(
      `${repositoryPath}docs/implementation/TOKEN_BROKER_OPERATIONS_AND_COMPLIANCE.md`,
      'utf8',
    );
    const kek = readFileSync(
      `${repositoryPath}docs/guides/TOKEN_BROKER_KEK_ROTATION_REWRAP_AND_DR.md`,
      'utf8',
    );
    expect(operations).toContain('**Designed-For Regulated Deployments**');
    expect(operations).toContain('Live-row deletion is not complete erasure.');
    expect(operations).not.toContain('achieves complete erasure');
    expect(operations).not.toMatch(/['"]ephemeral['"]/u);
    for (const row of [
      'RLS',
      'HSM/KMS custody',
      'FIPS-capable HSM/KMS operation',
      'Key administration',
      'Key availability',
      'Regulated mode',
      'Workload identity',
      'Redaction',
      'Non-PII audit',
      'Scope ceilings',
      'Offboarding',
      'Vendor revocation',
      'BAAs/DPAs',
      'Retention',
      'WORM/SIEM',
      'PITR',
      'Regional deployment',
    ]) {
      expect(operations).toContain(`| ${row} |`);
    }
    expect(kek).toContain('POST /internal/v1/admin/credentials/rewrap');
    expect(kek).toContain('"remainingDeprecatedReferences": 0');
    expect(kek).toContain('"safeToDeleteAfterUtc"');
    expect(kek).toContain('This is the implemented runbook');
  });

  it('retains the two-role preflight validation contract', () => {
    const preflight = readFileSync(
      `${repositoryPath}scripts/token-broker-postgres-preflight.mjs`,
      'utf8',
    );
    expect(preflight).toContain('app_runtime');
    expect(preflight).toContain('token_broker');
    expect(preflight).toContain('storage-only');
    expect(preflight).toContain('custody');
    expect(preflight).toContain('relforcerowsecurity');
  });
});
