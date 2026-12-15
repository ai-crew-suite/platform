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
import { randomBytes } from 'node:crypto';
import { ConfigReader } from '@backstage/config';
import { describe, expect, it, vi } from 'vitest';
import platformPlugin from '../plugin.js';

const registrations = Reflect.get(platformPlugin, 'getRegistrations')() as Array<{
  init: { func: (services: object) => Promise<void> };
}>;
const init = registrations[0]?.init.func;
if (!init) throw new Error('Platform plugin initialization is missing');

describe('platform plugin startup', () => {
  const token = randomBytes(32).toString('base64url');
  const services = {
    httpRouter: {},
    httpAuth: { credentials: vi.fn() },
    permissions: { authorize: vi.fn() },
    logger: {},
    lifecycle: {},
  };

  it('fails before opening connections when tenant, auth or internal credentials are missing or unsafe', async () => {
    const config = (tenantId: string | undefined, internalServiceToken: string | undefined, enabled = true) =>
      new ConfigReader({
        aiCrewSuite: {
          ...(tenantId === undefined ? {} : { tenantId }),
          ...(internalServiceToken === undefined ? {} : { internalServiceToken }),
        },
        permission: { enabled },
      });

    await expect(init({ ...services, config: config(undefined, token) })).rejects.toThrow('tenantId');
    await expect(init({ ...services, config: config(' ', token) })).rejects.toThrow('tenantId');
    await expect(init({ ...services, httpAuth: undefined, config: config('tenant-a', token) })).rejects.toThrow('httpAuth');
    await expect(init({ ...services, permissions: undefined, config: config('tenant-a', token) })).rejects.toThrow('PermissionsService');
    await expect(init({ ...services, config: config('tenant-a', token, false) })).rejects.toThrow('PermissionsService');
    await expect(init({
      ...services,
      config: new ConfigReader({
        aiCrewSuite: { tenantId: 'tenant-a', internalServiceToken: token },
        permission: { enabled: true },
        backend: { auth: { dangerouslyDisableDefaultAuthPolicy: true } },
      }),
    })).rejects.toThrow('authentication policy');
    await expect(init({ ...services, config: config('tenant-a', undefined) })).rejects.toThrow('internal service token');
    await expect(init({ ...services, config: config('tenant-a', 'short') })).rejects.toThrow('internal service token');
    await expect(init({ ...services, config: config('tenant-a', 'replace-me-with-a-random-secret-for-production-123') })).rejects.toThrow('internal service token');
    await expect(init({ ...services, config: config('tenant-a', token) })).rejects.toThrow('temporal.address');
  });

  it('validates rate-limit values before opening external connections', async () => {
    const config = new ConfigReader({
      aiCrewSuite: {
        tenantId: 'tenant-a',
        internalServiceToken: token,
        rateLimit: {
          windowSeconds: 0,
          maxRequests: 10,
        },
      },
      permission: { enabled: true },
    });

    await expect(init({ ...services, config })).rejects.toThrow(
      'aiCrewSuite.rateLimit.windowSeconds must be a positive integer',
    );
  });
});
