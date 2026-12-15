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

ALTER TABLE public.run_source_provenance
  DROP CONSTRAINT IF EXISTS run_source_provenance_source_kind_check;

ALTER TABLE public.run_source_provenance
  ADD CONSTRAINT run_source_provenance_source_kind_check
  CHECK (
    source_kind IN (
      'catalog',
      'techdocs',
      'kubernetes',
      'artifact',
      'attachment',
      'external'
    )
  );
