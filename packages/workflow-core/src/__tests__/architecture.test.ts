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
import { ESLint } from 'eslint';
import { resolve } from 'node:path';

const repositoryRoot = resolve(process.cwd(), '../..');
const eslint = new ESLint({ cwd: repositoryRoot });

async function lintFixture(source: string, filePath: string): Promise<string[]> {
  const results = await eslint.lintText(source, {
    filePath: resolve(repositoryRoot, filePath),
  });
  return results.flatMap(result =>
    result.messages.map(message => message.message),
  );
}

describe('architecture boundary fixtures', () => {
  it('rejects a forbidden Zone A framework import with a remediation diagnostic', async () => {
    const messages = await lintFixture(
      "import { WorkflowClient } from '@temporalio/client';",
      'packages/workflow-core/src/fixtures/forbidden-import.ts',
    );

    expect(messages.some(message => message.includes('Zone A is portable'))).toBe(
      true,
    );
  });

  it('rejects direct I/O globals in Zone A', async () => {
    const messages = await lintFixture(
      'export const endpoint = process.env.API_URL; fetch(endpoint);',
      'packages/workflow-core/src/fixtures/forbidden-globals.ts',
    );

    expect(messages.some(message => message.includes('Zones A and B'))).toBe(
      true,
    );
  });

  it('allows Zone B provider-neutral type-only imports', async () => {
    const messages = await lintFixture(
      "import type { LanguageModel } from 'ai';\n\nexport type Model = LanguageModel;",
      'packages/reasoning-core/src/fixtures/provider-types.ts',
    );

    expect(messages).toEqual([]);
  });

  it('allows an adapter to import a Zone A contract', async () => {
    const messages = await lintFixture(
      "export type { Clock } from '../../../workflow-core/src/ports/determinism.js';",
      'packages/model-adapter/src/fixtures/portable-contract.ts',
    );

    expect(messages).toEqual([]);
  });
});
