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
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from '../i18n/platform-messages.js';

/** A redacted prompt suggestion, with no target authority or execution token. */
export interface FollowUpSuggestion {
  readonly id: string;
  readonly label?: string;
  readonly prompt: string;
  readonly kind?: string;
}

/** Props for rendering optional, non-executing follow-up suggestions. */
export interface FollowUpSuggestionsProps {
  readonly suggestions: readonly FollowUpSuggestion[];
  readonly enabled: boolean;
  readonly budgetAvailable: boolean;
  readonly unavailable?: boolean;
  /** Server-authoritative availability status. */
  readonly status?: 'available' | 'budget_exhausted' | 'unavailable';
  /** BCP 47 display locale; suggestion identifiers and prompts are not translated. */
  readonly locale?: string;
  /** Submits the prompt through the caller's ordinary authenticated turn path. */
  readonly onSubmitTurn: (prompt: string) => void;
}

/** Renders eligible suggestion chips without dispatching speculative work. */
export function FollowUpSuggestions({
  suggestions,
  enabled,
  budgetAvailable,
  unavailable = false,
  status = 'available',
  locale,
  onSubmitTurn,
}: FollowUpSuggestionsProps): JSX.Element | null {
  const messages = getPlatformMessages(locale);
  if (!enabled || !budgetAvailable || status === 'budget_exhausted') return null;
  if (unavailable || status === 'unavailable') {
    return (
      <p
        role="status"
        dir={platformLanguageDirection(locale)}
        lang={platformLanguageTag(locale)}
      >
        {messages.suggestionsUnavailable}
      </p>
    );
  }
  if (suggestions.length === 0) return null;

  return (
    <ul
      aria-label={messages.followUpSuggestions}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      {suggestions.map(suggestion => (
        <li key={suggestion.id}>
          <button
            type="button"
            onClick={() => onSubmitTurn(suggestion.prompt)}
          >
            <bdi>{suggestion.label ?? suggestion.prompt}</bdi>
          </button>
        </li>
      ))}
    </ul>
  );
}
