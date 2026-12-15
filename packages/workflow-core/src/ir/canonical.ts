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
import { findInvalidJsonData } from './json.js';
import type { DefinitionManifest, DefinitionRef } from './schema.js';

const SHA256_INITIAL_HASH = Uint32Array.of(
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19,
);

const SHA256_ROUND_CONSTANTS = Uint32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
);

type SerializationFrame =
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'text'; readonly text: string };

/**
 * Serializes JSON data with object keys sorted lexicographically and array
 * order preserved. Rejects unsafe keys and values before serialization.
 *
 * @throws TypeError when input is not plain, acyclic JSON data.
 */
export function canonicalJsonStringify(value: unknown): string {
  const invalid = findInvalidJsonData(value);
  if (invalid.length > 0) {
    const first = invalid[0]!;
    throw new TypeError(`${first.code} at ${first.path || '/'}: ${first.message}`);
  }

  const output: string[] = [];
  const stack: SerializationFrame[] = [{ kind: 'value', value }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) {
      continue;
    }

    if (frame.kind === 'text') {
      output.push(frame.text);
      continue;
    }

    const current = frame.value;
    if (
      current === null ||
      typeof current === 'string' ||
      typeof current === 'number' ||
      typeof current === 'boolean'
    ) {
      output.push(JSON.stringify(current));
      continue;
    }

    if (Array.isArray(current)) {
      stack.push({ kind: 'text', text: ']' });
      for (let index = current.length - 1; index >= 0; index -= 1) {
        stack.push({ kind: 'value', value: current[index] });
        if (index > 0) {
          stack.push({ kind: 'text', text: ',' });
        }
      }
      stack.push({ kind: 'text', text: '[' });
      continue;
    }

    const objectValue = current as Record<string, unknown>;
    const keys = Object.keys(objectValue).sort();
    stack.push({ kind: 'text', text: '}' });
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      const key = keys[index]!;
      stack.push({ kind: 'value', value: objectValue[key] });
      stack.push({ kind: 'text', text: ':' });
      stack.push({ kind: 'text', text: JSON.stringify(key) });
      if (index > 0) {
        stack.push({ kind: 'text', text: ',' });
      }
    }
    stack.push({ kind: 'text', text: '{' });
  }

  return output.join('');
}

/**
 * Computes the SHA-256 digest of the manifest's canonical revision inputs.
 *
 * The manifest digest covers the graph IR, JSON Schema projections, and
 * extension name/version entries. Handler code has its separate bundle digest.
 */
export function computeManifestDigest(
  manifest: Pick<
    DefinitionManifest,
    'graphIR' | 'inputJsonSchema' | 'outputJsonSchema' | 'extensions'
  > &
  Partial<Pick<DefinitionManifest, 'promptContextSources' | 'promptPacks' | 'promptProvenance' | 'schedules' | 'agentDefinition' | 'goalReconciliation' | 'streaming' | 'migrations' | 'policies'>>,
): string {
  const digestInput = {
    graphIR: manifest.graphIR,
    inputJsonSchema: manifest.inputJsonSchema,
    ...(manifest.outputJsonSchema === undefined
      ? {}
      : { outputJsonSchema: manifest.outputJsonSchema }),
    extensions: manifest.extensions,
    ...(manifest.promptContextSources === undefined ? {} : { promptContextSources: manifest.promptContextSources }),
    ...(manifest.promptPacks === undefined ? {} : { promptPacks: manifest.promptPacks }),
    ...(manifest.promptProvenance === undefined ? {} : { promptProvenance: manifest.promptProvenance }),
    ...(manifest.schedules === undefined ? {} : { schedules: manifest.schedules }),
    ...(manifest.agentDefinition === undefined ? {} : { agentDefinition: manifest.agentDefinition }),
    ...(manifest.goalReconciliation === undefined ? {} : { goalReconciliation: manifest.goalReconciliation }),
    ...(manifest.streaming === undefined ? {} : { streaming: manifest.streaming }),
    ...(manifest.migrations === undefined ? {} : { migrations: manifest.migrations }),
    ...(manifest.policies === undefined ? {} : { policies: manifest.policies }),
  };
  return sha256Hex(canonicalJsonStringify(digestInput));
}

/**
 * Confirms that a manifest's stored digest matches its canonical revision
 * inputs.
 */
export function verifyDefinitionManifestDigest(manifest: DefinitionManifest): boolean {
  return manifest.manifestDigest === computeManifestDigest(manifest);
}

/**
 * Extracts the immutable revision identity tuple from a manifest.
 */
export function definitionRefFromManifest(manifest: DefinitionManifest): DefinitionRef {
  return {
    definitionId: manifest.definitionId,
    manifestDigest: manifest.manifestDigest,
    handlersDigest: manifest.handlersDigest,
  };
}

export function sha256Hex(value: string): string {
  const input = new TextEncoder().encode(value);
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(input);
  padded[input.length] = 0x80;
  const bitLength = BigInt(input.length) * 8n;
  for (let index = 0; index < 8; index += 1) {
    padded[padded.length - 1 - index] = Number(
      (bitLength >> BigInt(index * 8)) & 0xffn,
    );
  }

  const hash = SHA256_INITIAL_HASH.slice();
  const words = new Uint32Array(64);

  for (let blockOffset = 0; blockOffset < padded.length; blockOffset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const offset = blockOffset + index * 4;
      words[index] =
        (padded[offset]! << 24) |
        (padded[offset + 1]! << 16) |
        (padded[offset + 2]! << 8) |
        padded[offset + 3]!;
    }

    for (let index = 16; index < 64; index += 1) {
      const previous15 = words[index - 15]!;
      const previous2 = words[index - 2]!;
      const sigma0 =
        rotateRight(previous15, 7) ^
        rotateRight(previous15, 18) ^
        (previous15 >>> 3);
      const sigma1 =
        rotateRight(previous2, 17) ^
        rotateRight(previous2, 19) ^
        (previous2 >>> 10);
      words[index] =
        (words[index - 16]! + sigma0 + words[index - 7]! + sigma1) >>> 0;
    }

    let a = hash[0]!;
    let b = hash[1]!;
    let c = hash[2]!;
    let d = hash[3]!;
    let e = hash[4]!;
    let f = hash[5]!;
    let g = hash[6]!;
    let h = hash[7]!;

    for (let index = 0; index < 64; index += 1) {
      const upperSigma1 =
        rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 =
        (h + upperSigma1 + choose + SHA256_ROUND_CONSTANTS[index]! + words[index]!) >>> 0;
      const upperSigma0 =
        rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (upperSigma0 + majority) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0]! + a) >>> 0;
    hash[1] = (hash[1]! + b) >>> 0;
    hash[2] = (hash[2]! + c) >>> 0;
    hash[3] = (hash[3]! + d) >>> 0;
    hash[4] = (hash[4]! + e) >>> 0;
    hash[5] = (hash[5]! + f) >>> 0;
    hash[6] = (hash[6]! + g) >>> 0;
    hash[7] = (hash[7]! + h) >>> 0;
  }

  return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('');
}

function rotateRight(value: number, count: number): number {
  return (value >>> count) | (value << (32 - count));
}
