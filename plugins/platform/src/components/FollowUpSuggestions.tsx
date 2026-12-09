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

/** A redacted prompt suggestion, with no target authority or execution token. */
export interface FollowUpSuggestion {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

/** Props for rendering optional, non-executing follow-up suggestions. */
export interface FollowUpSuggestionsProps {
  readonly suggestions: readonly FollowUpSuggestion[];
  readonly enabled: boolean;
  readonly budgetAvailable: boolean;
  readonly unavailable?: boolean;
  /** Submits the prompt through the caller's ordinary authenticated turn path. */
  readonly onSubmitTurn: (prompt: string) => void;
}

/** Renders eligible suggestion chips without dispatching speculative work. */
export function FollowUpSuggestions({
  suggestions,
  enabled,
  budgetAvailable,
  unavailable = false,
  onSubmitTurn,
}: FollowUpSuggestionsProps): JSX.Element | null {
  if (!enabled || !budgetAvailable) return null;
  if (unavailable) {
    return <p role="status">Follow-up suggestions are temporarily unavailable.</p>;
  }
  if (suggestions.length === 0) return null;

  return (
    <ul aria-label="Follow-up suggestions">
      {suggestions.map(suggestion => (
        <li key={suggestion.id}>
          <button
            type="button"
            onClick={() => onSubmitTurn(suggestion.prompt)}
          >
            {suggestion.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
