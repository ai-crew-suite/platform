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
import type { PrincipalRef } from '../identity/contracts.js';

/** A declarative schedule template that never activates a live schedule. */
export interface ScheduleDeclaration {
  readonly preset?: 'Once' | 'Hourly' | 'Daily' | 'Weekly' | 'Monthly';
  readonly rrule?: string;
  readonly cron?: string;
  readonly timezone: string;
  readonly executionPrincipal:
    | { readonly kind: 'owner' }
    | { readonly kind: 'service'; readonly principal: PrincipalRef };
  readonly attributedActor?: PrincipalRef;
  readonly capabilities?: readonly string[];
  readonly prefilter?: () => boolean;
}

/** Validates a schedule declaration and previews its next timestamps. */
export function compileScheduleTemplate(
  declaration: ScheduleDeclaration,
  from = new Date(),
): readonly string[] {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: declaration.timezone }).format(from);
  } catch {
    throw new RangeError('Schedule timezone must be a valid IANA timezone.');
  }
  if (!declaration.preset && !declaration.rrule && !declaration.cron) {
    throw new TypeError('A schedule must declare a preset, RRULE, or cron.');
  }
  if (declaration.cron && !/^[*\d,/\-]+\s+[*\d,/\-]+\s+[*\d,/\-]+\s+[*\d,/\-]+\s+[*\d,/\-]+$/.test(declaration.cron)) {
    throw new RangeError('Invalid cron expression.');
  }
  if (declaration.rrule && !/^RRULE:/i.test(declaration.rrule)) {
    throw new RangeError('Invalid RRULE expression.');
  }
  if (declaration.executionPrincipal.kind === 'service' &&
    declaration.executionPrincipal.principal.kind !== 'service') {
    throw new TypeError('Registered service schedules require a service principal.');
  }
  const previews: string[] = [];
  for (let index = 1; index <= 5; index += 1) {
    const next = new Date(from);
    const step = declaration.preset === 'Hourly'
      ? index * 60 * 60 * 1000
      : index * 24 * 60 * 60 * 1000;
    next.setTime(from.getTime() + step);
    previews.push(next.toISOString());
  }
  return Object.freeze(previews);
}
