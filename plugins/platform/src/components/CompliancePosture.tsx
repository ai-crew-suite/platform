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
import React from 'react';
import {
  COMPLIANCE_POSTURE,
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from '../i18n/platform-messages.js';

/** Props for the fixed compliance design-posture disclosure. */
export interface CompliancePostureProps {
  /** BCP 47 display locale; it never affects policy or capability data. */
  readonly locale?: string;
}

/** Renders the platform design posture and explicit non-certification disclaimer. */
export function CompliancePosture({
  locale,
}: CompliancePostureProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  return (
    <footer
      aria-label={messages.complianceLabel}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      <strong><bdi>{COMPLIANCE_POSTURE}</bdi></strong>
      <p>{messages.complianceDisclaimer}</p>
    </footer>
  );
}
