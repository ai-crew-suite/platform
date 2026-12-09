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

/** Speech-friendly response data and client-local playback state. */
export interface VoiceResponseProps {
  readonly spokenSummary: string;
  readonly speaking: boolean;
  /** Stops local speech synchronously; it does not signal or cancel the run. */
  readonly stopLocalSpeech: () => void;
  readonly children?: React.ReactNode;
}

/** Presents concise speech text beside full visual output and local barge-in. */
export function VoiceResponse({
  spokenSummary,
  speaking,
  stopLocalSpeech,
  children,
}: VoiceResponseProps): JSX.Element {
  return (
    <section aria-label="Voice response">
      <p aria-label="Spoken summary">{spokenSummary}</p>
      {children}
      {speaking && (
        <button type="button" onClick={stopLocalSpeech}>
          Stop speaking
        </button>
      )}
    </section>
  );
}
