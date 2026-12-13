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
import { describe, expect, it, vi } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  classifyHttpAuthFailure,
  IngressError,
  resolveIngress,
  stripUntrustedIdentityHeaders,
  validateIngressBindings,
  validateInternalServiceToken,
} from '../ingress.js';
import type { Request } from 'express';

describe('startup ingress validation', () => {
  const bindings = {
    tenantResolver: { resolve: async () => createTenantRef('tenant-a') },
    httpAuth: { credentials: vi.fn() },
    permissions: { authorize: vi.fn() },
    permissionsEnabled: true,
  };

  it('requires the tenant, auth, and enabled permissions bindings', () => {
    expect(() => validateIngressBindings(bindings)).not.toThrow();
    expect(() => validateIngressBindings({ ...bindings, tenantResolver: undefined })).toThrow('TenantResolver');
    expect(() => validateIngressBindings({ ...bindings, httpAuth: undefined })).toThrow('httpAuth');
    expect(() => validateIngressBindings({ ...bindings, permissions: undefined })).toThrow('PermissionsService');
    expect(() => validateIngressBindings({ ...bindings, permissionsEnabled: undefined })).toThrow('PermissionsService');
    expect(() => validateIngressBindings({ ...bindings, permissionsEnabled: false })).toThrow('PermissionsService');
    expect(() => validateIngressBindings({ ...bindings, defaultAuthPolicyDisabled: true })).toThrow('authentication policy');
  });

  it('rejects missing, weak, repeated, and placeholder service credentials', () => {
    for (const token of [
      undefined,
      '',
      'short',
      '0123456789abcdefghijklmnoPQRSTU',
      'a'.repeat(48),
      'replace-me-with-a-random-secret-for-production-123',
      'abcdefghijklmnopqrstuvwxyz0123456789',
    ]) {
      expect(() => validateInternalServiceToken(token)).toThrow('internal service token');
    }
    const token = randomBytes(32).toString('base64url');
    expect(validateInternalServiceToken(token)).toBe(token);
  });
});

describe('resolveIngress', () => {
  it('returns a verified tenant and user principal', async () => {
    const resolved = await resolveIngress(
      {
        token: 'verified',
        principal: { type: 'user', userEntityRef: 'user:default/alice' },
      },
      { resolve: async () => createTenantRef('tenant-a') },
    );

    expect(resolved.tenantRef).toBe('tenant-a');
    expect(resolved.principalRef).toEqual({
      kind: 'user',
      entityRef: 'user:default/alice',
    });
  });

  describe('identity boundary', () => {
    it('strips forged identity and forwarding headers from direct peers', () => {
      const request = {
        socket: { remoteAddress: '198.51.100.20' },
        headers: {
          'x-forwarded-user': 'admin',
          'x-tenant-id': 'other',
          authorization: 'Bearer verified',
        },
      } as unknown as Request;
      stripUntrustedIdentityHeaders(request, ['10.0.0.2']);
      expect(request.headers).not.toHaveProperty('x-forwarded-user');
      expect(request.headers).not.toHaveProperty('x-tenant-id');
      expect(request.headers['authorization']).toBe('Bearer verified');
    });

    it('preserves configured trusted-proxy headers', () => {
      const request = {
        socket: { remoteAddress: '::ffff:10.0.0.2' },
        headers: { 'x-forwarded-user': 'alice' },
      } as unknown as Request;
      stripUntrustedIdentityHeaders(request, ['10.0.0.2']);
      expect(request.headers['x-forwarded-user']).toBe('alice');
    });

    it('distinguishes credential failure from identity-provider outage', () => {
      expect(classifyHttpAuthFailure(new Error('invalid token'))).toMatchObject({
        status: 401,
      });
      expect(classifyHttpAuthFailure({ status: 503, code: 'IDP_UNAVAILABLE' })).toMatchObject({
        status: 503,
      });
    });
  });

  it('fails closed for missing credentials', async () => {
    await expect(resolveIngress(undefined, {
      resolve: async () => createTenantRef('tenant-a'),
    })).rejects.toMatchObject<Partial<IngressError>>({
      status: 401,
    });
  });

  it('maps tenant resolver outages to 503', async () => {
    await expect(resolveIngress(
      {
        token: 'verified',
        principal: { type: 'user', userEntityRef: 'user:default/alice' },
      },
      { resolve: async () => { throw new Error('IdP unavailable'); } },
    )).rejects.toMatchObject<Partial<IngressError>>({
      status: 503,
    });
  });
});
