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
import type { JsonObject, JsonSchema } from '../ir/schema.js';

/** Typed plugin slash-prompt declaration. */
export interface SlashPromptDeclaration {
  readonly command: string;
  readonly pluginId: string;
  readonly inputSchema: JsonSchema;
  readonly targets: readonly (
    | { readonly kind: 'workflow'; readonly targetId: string }
    | { readonly kind: 'agent'; readonly targetId: string }
  )[];
  readonly metadata?: JsonObject;
  readonly previewConfirmed?: boolean;
}

/** Validates slash-prompt cardinality, reserved names, and preview state. */
export function validateSlashPrompt(prompt: SlashPromptDeclaration): readonly string[] {
  const errors: string[] = [];
  if (prompt.targets.length !== 1) errors.push('Slash prompt requires exactly one target.');
  if (!/^[a-z][a-z0-9-]*$/.test(prompt.command)) errors.push('Invalid slash-prompt command.');
  if (['model', 'workflow', 'agent', 'troubleshoot'].includes(prompt.command)) {
    errors.push('Reserved slash-prompt command.');
  }
  if (prompt.previewConfirmed !== true) errors.push('Preview confirmation is required.');
  return errors;
}

/** Creates an admitted typed slash-prompt declaration. */
export function defineSlashPrompt(prompt: SlashPromptDeclaration): Readonly<SlashPromptDeclaration> {
  const errors = validateSlashPrompt(prompt);
  if (errors.length > 0) throw new TypeError(errors.join(','));
  return Object.freeze({
    ...prompt,
    targets: Object.freeze(prompt.targets.map(target => Object.freeze({ ...target }))),
  });
}

/** Freezes the admitted slash-prompt registry and rejects primary/alias collisions. */
export function freezeSlashPromptRegistry(
  prompts: readonly SlashPromptDeclaration[],
): readonly Readonly<SlashPromptDeclaration>[] {
  const aliases = new Set<string>();
  const admitted = prompts.map(prompt => defineSlashPrompt(prompt));
  for (const prompt of admitted) {
    for (const alias of [`/${prompt.command}`, `/${prompt.pluginId}:${prompt.command}`]) {
      if (aliases.has(alias)) {
        throw new TypeError(`Slash prompt alias collision: ${alias}`);
      }
      aliases.add(alias);
    }
  }
  return Object.freeze(admitted);
}
