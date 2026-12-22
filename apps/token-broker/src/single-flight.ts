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

/** Idempotent release returned after acquiring one named operation scope. */
export type SingleFlightRelease = () => void;

/** Process-local bounded overlap guard shared by manual and scheduled work. */
export class SingleFlightGuard {
  private readonly acquired = new Set<string>();

  /** Acquires one exact scope, returning undefined for an overlapping call. */
  public tryAcquire(scope: string): SingleFlightRelease | undefined {
    if (
      scope.length === 0 ||
      scope.length > 256 ||
      scope !== scope.trim() ||
      /[\u0000-\u001f\u007f]/u.test(scope)
    ) {
      throw new TypeError('Single-flight scope is invalid');
    }
    if (this.acquired.has(scope)) return undefined;
    this.acquired.add(scope);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.acquired.delete(scope);
    };
  }
}
