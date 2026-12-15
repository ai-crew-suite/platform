import { createFlatConfigForWorkspace } from '@ai-crew-suite/crew-cli';
import boundaries from 'eslint-plugin-boundaries';

const zoneFiles = [
  'packages/workflow-core/src/**/*.{ts,tsx}',
  'packages/reasoning-core/src/**/*.{ts,tsx}',
  'packages/*-adapter/src/**/*.{ts,tsx}',
  'plugins/*/src/**/*.{ts,tsx}',
  'apps/*/src/**/*.{ts,tsx}',
];

const ioImportPattern = {
  group: [
    'fs',
    'fs/*',
    'node:fs',
    'node:fs/*',
    'net',
    'node:net',
    'child_process',
    'node:child_process',
  ],
  message: 'Zones A and B cannot perform I/O; move this dependency to an adapter.',
};

const forbiddenCoreImports = [
  {
    group: [
      '@backstage/*',
      '@temporalio/*',
      'ai',
      '@ai-sdk/*',
      'express',
      'react',
      'pg',
      'postgres',
      'knex',
      'ioredis',
      'better-sqlite3',
    ],
    message:
      'Zone A is portable; move framework, worker, model, and storage imports to an adapter or composition root.',
  },
];

const ioRestrictions = {
  'no-restricted-globals': [
    'error',
    {
      name: 'fetch',
      message: 'Zones A and B cannot perform I/O; use a port implemented by an adapter.',
    },
    {
      name: 'process',
      message: 'Zones A and B cannot read process state; inject configuration through composition roots.',
    },
  ],
  'no-restricted-imports': [
    'error',
    {
      patterns: [ioImportPattern],
    },
  ],
  'no-restricted-properties': [
    'error',
    {
      object: 'process',
      property: 'env',
      message: 'Zones A and B cannot read process.env; inject configuration through composition roots.',
    },
  ],
};

const zoneRules = {
  files: zoneFiles,
  ignores: ['**/src/**/__tests__/**'],
  plugins: { boundaries },
  settings: {
    'boundaries/elements': [
      { type: 'workflow-core', pattern: 'packages/workflow-core/src/**' },
      { type: 'reasoning-core', pattern: 'packages/reasoning-core/src/**' },
      { type: 'adapter', pattern: 'packages/*-adapter/src/**' },
      { type: 'prompt-context-common', pattern: 'plugins/prompt-context-common/src/**' },
      { type: 'prompt-context-backend', pattern: 'plugins/prompt-context-backend/src/**' },
      { type: 'platform-backend', pattern: 'plugins/platform-backend/src/**' },
      { type: 'platform-frontend', pattern: 'plugins/platform/src/**' },
      { type: 'worker-root', pattern: 'apps/execution-worker/src/**' },
      { type: 'broker-root', pattern: 'apps/token-broker/src/**' },
    ],
  },
  rules: {
    'boundaries/dependencies': [
      'error',
      {
        default: 'disallow',
        policies: [
          {
            from: { element: { type: 'reasoning-core' } },
            allow: { to: { element: { type: 'workflow-core' } } },
          },
          {
            from: { element: { type: 'adapter' } },
            allow: { to: { element: { types: ['workflow-core', 'reasoning-core'] } } },
          },
          {
            from: { element: { type: 'platform-backend' } },
            allow: { to: { element: { types: ['workflow-core', 'reasoning-core', 'adapter'] } } },
          },
          {
            from: { element: { type: 'prompt-context-backend' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'adapter',
                    'prompt-context-common',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'platform-frontend' } },
            allow: {
              to: {
                element: {
                  types: ['workflow-core', 'prompt-context-common'],
                },
              },
            },
          },
          {
            from: { element: { type: 'worker-root' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'adapter',
                    'prompt-context-common',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'broker-root' } },
            allow: { to: { element: { types: ['workflow-core', 'reasoning-core', 'adapter'] } } },
          },
        ],
      },
    ],
    '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
  },
};

const zoneA = {
  files: ['packages/workflow-core/src/**/*.{ts,tsx}'],
  ignores: ['**/src/**/__tests__/**'],
  rules: {
    ...ioRestrictions,
    'no-restricted-imports': [
      'error',
      { patterns: [ioImportPattern, ...forbiddenCoreImports] },
    ],
  },
};

const zoneB = {
  files: ['packages/reasoning-core/src/**/*.{ts,tsx}'],
  ignores: ['**/src/**/__tests__/**'],
  rules: {
    ...ioRestrictions,
    'no-restricted-imports': [
      'error',
      {
        paths: [
          {
            name: 'ai',
            allowTypeImports: true,
            message: 'Zone B may use ai only as an import type.',
          },
          {
            name: '@ai-sdk/provider',
            allowTypeImports: true,
            message: 'Zone B may use @ai-sdk/provider only as an import type.',
          },
          { name: '@backstage/core-plugin-api', message: 'Move Backstage imports to the platform adapter.' },
          { name: '@temporalio/client', message: 'Move Temporal imports to the Temporal adapter.' },
          { name: '@temporalio/worker', message: 'Move worker imports to apps/execution-worker.' },
          { name: 'express', message: 'Move framework imports to the platform adapter.' },
          { name: 'react', message: 'Move UI imports to the frontend adapter.' },
        ],
        patterns: [
          ioImportPattern,
          {
            regex: '^@ai-sdk/(?!provider$)',
            message: 'Vendor model SDKs belong in packages/model-adapter.',
          },
        ],
      },
    ],
  },
};

const promptContextCommon = {
  files: ['plugins/prompt-context-common/src/**/*.{ts,tsx}'],
  ignores: ['**/src/**/__tests__/**'],
  rules: {
    'no-restricted-globals': [
      'error',
      { name: 'process', message: 'Prompt-context common must be isomorphic.' },
      { name: 'Buffer', message: 'Prompt-context common must be isomorphic.' },
    ],
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            regex: '^(node:)?(assert|async_hooks|buffer|child_process|cluster|crypto|dgram|dns|fs|http|https|module|net|os|path|perf_hooks|process|readline|stream|tls|tty|url|util|v8|vm|worker_threads|zlib)(/.*)?$',
            message: 'Prompt-context common cannot import Node.js builtins.',
          },
          {
            group: ['@backstage/backend-*'],
            message: 'Prompt-context common cannot import Backstage backend packages.',
          },
        ],
      },
    ],
  },
};

export default [
  ...createFlatConfigForWorkspace(),
  zoneRules,
  zoneA,
  zoneB,
  promptContextCommon,
];
