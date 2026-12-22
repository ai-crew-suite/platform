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
  COMPLIANCE_DISCLAIMER,
  COMPLIANCE_POSTURE,
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from '../platform-messages.js';

describe('platform messages', () => {
  it('uses safe English fallback for missing, malformed, and unsupported BCP 47 locales', () => {
    for (const locale of [undefined, 'not_a_locale', 'ja-JP']) {
      expect(getPlatformMessages(locale).runInspector).toBe('Run inspector');
      expect(platformLanguageDirection(locale)).toBe('ltr');
      expect(platformLanguageTag(locale)).toBe('en');
    }
  });

  it('resolves regional BCP 47 tags and RTL direction without changing semantic values', () => {
    const spanish = getPlatformMessages('es-MX');
    const arabic = getPlatformMessages('ar-EG');

    expect(spanish.runInspector).toBe('Inspector de ejecución');
    expect(arabic.runInspector).toBe('فاحص التشغيل');
    expect(platformLanguageDirection('ar-EG')).toBe('rtl');
    expect(platformLanguageTag('ar-EG')).toBe('ar');
    expect(arabic.status).toBe('Status');
  });

  it('keeps the exact design posture and explicit non-certification disclaimer', () => {
    expect(COMPLIANCE_POSTURE).toBe('Designed-For Regulated Deployments');
    expect(COMPLIANCE_DISCLAIMER).toContain('not a certification');
  });

  it('exposes non-secret P9 connection and reauthorization messages', () => {
    const messages = getPlatformMessages('en');

    expect(messages.connectedAccounts).toBe('Connected Accounts');
    expect(messages.revocationPending).toBe('Revocation Pending');
    expect(messages.externalConsentUnsupported).toContain('not supported');
    expect(messages.reauthRequired('GitHub')).toContain('GitHub');
  });

  it('localizes external broker mode and verification guidance', () => {
    expect(getPlatformMessages('en').externalCredentialProvider)
      .toBe('External Credential Provider');
    expect(getPlatformMessages('es').externalManagementUnavailable)
      .toContain('portal externo');
    expect(getPlatformMessages('ar').externalVerificationUnavailable)
      .toContain('Backstage');
    expect(getPlatformMessages('en').externalProviderMode('Enterprise'))
      .toContain('Enterprise');
  });
});
