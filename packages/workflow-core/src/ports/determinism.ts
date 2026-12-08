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

/**
 * Supplies time to runtime logic without coupling it to ambient clocks.
 */
export interface Clock {
  /** Returns the current time as epoch milliseconds. */
  nowMs(): number;

  /** Returns the current time as an ISO-8601 string. */
  nowIso(): string;
}

/**
 * Supplies stable identifiers to runtime logic without using ambient randomness.
 */
export interface IdGenerator {
  /** Returns the next identifier from the injected generator. */
  nextId(): string;
}
