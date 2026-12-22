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
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dockerfilePath = fileURLToPath(
  new URL('../../Dockerfile', import.meta.url),
);
const entrypointPath = fileURLToPath(
  new URL('../../container-entrypoint.c', import.meta.url),
);
const healthcheckPath = fileURLToPath(
  new URL('../../container-healthcheck.mjs', import.meta.url),
);

describe('P11 hardened token broker container', () => {
  it('freezes the hardened multi-stage image contract', () => {
    const dockerfile = readFileSync(dockerfilePath, 'utf8');
    const entrypoint = readFileSync(entrypointPath, 'utf8');
    const healthcheck = readFileSync(healthcheckPath, 'utf8');
    expect(dockerfile).toContain('AS builder');
    expect(dockerfile).toContain('AS production-dependencies');
    expect(dockerfile).toContain('USER 65532:65532');
    expect(dockerfile).toContain('ENV NODE_ENV=production');
    expect(dockerfile).toMatch(
      /HEALTHCHECK[\s\S]+container-healthcheck\.mjs/u,
    );
    expect(dockerfile).toContain('COPY --from=builder /container-entrypoint');
    expect(dockerfile).toContain('/bin/sh /bin/dash /bin/bash');
    expect(entrypoint).toContain('PR_SET_DUMPABLE, 0');
    expect(entrypoint).toContain('execv');
    expect(healthcheck).toContain('/readyz');
    expect(healthcheck).not.toContain('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN');
    expect(healthcheck).not.toContain('TOKEN_BROKER_DATABASE_URL');
  });

  it.skipIf(process.env['RUN_CONTAINER_TESTS'] !== '1')(
    'enforces the running image security contract',
    () => {
      const image = 'ai-crew-suite/token-broker:local';
      const inspect = spawnSync('docker', ['image', 'inspect', image], {
        encoding: 'utf8',
      });
      expect(inspect.status, inspect.stderr).toBe(0);
      const inspected: unknown = JSON.parse(inspect.stdout);
      if (!Array.isArray(inspected) || inspected.length !== 1) {
        throw new TypeError('Docker image inspection is invalid');
      }
      const imageRecord = inspected[0];
      if (
        imageRecord === null ||
        typeof imageRecord !== 'object' ||
        !('Config' in imageRecord) ||
        imageRecord.Config === null ||
        typeof imageRecord.Config !== 'object'
      ) {
        throw new TypeError('Docker image config is invalid');
      }
      expect(Reflect.get(imageRecord.Config, 'User')).toBe('65532:65532');
      const create = spawnSync('docker', [
        'create',
        image,
        '/usr/local/bin/node',
        '-e',
        'process.exit(0)',
      ], { encoding: 'utf8' });
      expect(create.status, create.stderr).toBe(0);
      const containerId = create.stdout.trim();
      try {
        const containerInspect = spawnSync(
          'docker',
          ['container', 'inspect', containerId],
          { encoding: 'utf8' },
        );
        expect(containerInspect.status, containerInspect.stderr).toBe(0);
        const containers: unknown = JSON.parse(containerInspect.stdout);
        if (
          !Array.isArray(containers) ||
          containers[0] === null ||
          typeof containers[0] !== 'object' ||
          !('Config' in containers[0]) ||
          containers[0].Config === null ||
          typeof containers[0].Config !== 'object'
        ) {
          throw new TypeError('Docker container config is invalid');
        }
        expect(Reflect.get(containers[0].Config, 'Healthcheck'))
          .toMatchObject({
            Test: expect.arrayContaining([
              '/app/apps/token-broker/container-healthcheck.mjs',
            ]),
          });
      } finally {
        spawnSync('docker', ['rm', '--force', containerId], {
          encoding: 'utf8',
        });
      }

      const probe = spawnSync('docker', [
        'run',
        '--rm',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges:true',
        image,
        '/usr/local/bin/node',
        '-e',
        "const fs=require('fs');const s=fs.readFileSync('/proc/self/status','utf8');const cap=/\\nCapEff:\\s+([0-9a-f]+)/i.exec(s)?.[1]??'0';console.log(JSON.stringify({ptrace:(BigInt('0x'+cap)&(1n<<19n))===0n,noNewPrivileges:/\\nNoNewPrivs:\\s+1/.test(s)}))",
      ], { encoding: 'utf8' });
      expect(probe.status, probe.stderr).toBe(0);
      expect(JSON.parse(probe.stdout)).toEqual({
        ptrace: true,
        noNewPrivileges: true,
      });
      const dumpability = spawnSync('docker', [
        'run',
        '--rm',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges:true',
        image,
        '--probe-dumpability',
      ], { encoding: 'utf8' });
      expect(dumpability.status, dumpability.stderr).toBe(0);
      expect(dumpability.stdout.trim()).toBe('0');

      const shell = spawnSync('docker', [
        'run',
        '--rm',
        '--entrypoint',
        '/bin/sh',
        image,
      ], { encoding: 'utf8' });
      expect(shell.status).not.toBe(0);
    },
    60_000,
  );
});
