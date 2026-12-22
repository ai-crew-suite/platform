import { createFlatConfigForWorkspace } from '@ai-crew-suite/crew-cli';
import boundaries from 'eslint-plugin-boundaries';

const zoneFiles = [
  'packages/workflow-core/src/**/*.{ts,tsx}',
  'packages/reasoning-core/src/**/*.{ts,tsx}',
  'packages/*-adapter/src/**/*.{ts,tsx}',
  'packages/token-broker-client/src/**/*.{ts,tsx}',
  'packages/token-broker-external-*/src/**/*.{ts,tsx}',
  'packages/token-broker-runtime/src/**/*.{ts,tsx}',
  'packages/token-broker-providers/src/**/*.{ts,tsx}',
  'packages/token-broker-kms-*/src/**/*.{ts,tsx}',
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
      { type: 'platform-backend-tests', pattern: 'plugins/platform-backend/src/**/__tests__/**' },
      { type: 'worker-tests', pattern: 'apps/execution-worker/src/**/__tests__/**' },
      { type: 'capability-tests', pattern: 'packages/capability-adapter/src/**/__tests__/**' },
      { type: 'token-broker-client', pattern: 'packages/token-broker-client/src/**' },
      { type: 'token-broker-client', pattern: 'packages/token-broker-client/dist/**' },
      {
        type: 'token-broker-external-adapter-tests',
        pattern: 'packages/token-broker-external-{aws,azure,gcp,oidc,vault}/src/**/__tests__/**',
      },
      { type: 'token-broker-external-testkit', pattern: 'packages/token-broker-external-testkit/src/**' },
      { type: 'token-broker-external-testkit', pattern: 'packages/token-broker-external-testkit/dist/**' },
      { type: 'token-broker-external-oidc', pattern: 'packages/token-broker-external-oidc/src/**' },
      { type: 'token-broker-external-oidc', pattern: 'packages/token-broker-external-oidc/dist/**' },
      { type: 'token-broker-external-vault', pattern: 'packages/token-broker-external-vault/src/**' },
      { type: 'token-broker-external-vault', pattern: 'packages/token-broker-external-vault/dist/**' },
      { type: 'token-broker-external-aws', pattern: 'packages/token-broker-external-aws/src/**' },
      { type: 'token-broker-external-aws', pattern: 'packages/token-broker-external-aws/dist/**' },
      { type: 'token-broker-external-gcp', pattern: 'packages/token-broker-external-gcp/src/**' },
      { type: 'token-broker-external-gcp', pattern: 'packages/token-broker-external-gcp/dist/**' },
      { type: 'token-broker-external-azure', pattern: 'packages/token-broker-external-azure/src/**' },
      { type: 'token-broker-external-azure', pattern: 'packages/token-broker-external-azure/dist/**' },
      { type: 'token-broker-runtime', pattern: 'packages/token-broker-runtime/src/**' },
      { type: 'token-broker-runtime', pattern: 'packages/token-broker-runtime/dist/**' },
      { type: 'token-broker-providers', pattern: 'packages/token-broker-providers/src/**' },
      { type: 'token-broker-providers', pattern: 'packages/token-broker-providers/dist/**' },
      { type: 'token-broker-kms-testkit', pattern: 'packages/token-broker-kms-testkit/src/**' },
      { type: 'token-broker-kms-testkit', pattern: 'packages/token-broker-kms-testkit/dist/**' },
      { type: 'token-broker-kms-aws', pattern: 'packages/token-broker-kms-aws/src/**' },
      { type: 'token-broker-kms-aws', pattern: 'packages/token-broker-kms-aws/dist/**' },
      { type: 'token-broker-kms-gcp', pattern: 'packages/token-broker-kms-gcp/src/**' },
      { type: 'token-broker-kms-gcp', pattern: 'packages/token-broker-kms-gcp/dist/**' },
      { type: 'token-broker-kms-azure', pattern: 'packages/token-broker-kms-azure/src/**' },
      { type: 'token-broker-kms-azure', pattern: 'packages/token-broker-kms-azure/dist/**' },
      { type: 'storage-postgres', pattern: 'packages/storage-postgres/src/**' },
      { type: 'storage-postgres', pattern: 'packages/storage-postgres/dist/**' },
      { type: 'capability-adapter', pattern: 'packages/capability-adapter/src/**' },
      { type: 'capability-adapter', pattern: 'packages/capability-adapter/dist/**' },
      { type: 'workflow-core', pattern: 'packages/workflow-core/src/**' },
      { type: 'workflow-core', pattern: 'packages/workflow-core/dist/**' },
      { type: 'reasoning-core', pattern: 'packages/reasoning-core/src/**' },
      { type: 'adapter', pattern: 'packages/*-adapter/src/**' },
      { type: 'prompt-context-common', pattern: 'plugins/prompt-context-common/src/**' },
      { type: 'prompt-context-backend', pattern: 'plugins/prompt-context-backend/src/**' },
      { type: 'platform-backend', pattern: 'plugins/platform-backend/src/**' },
      { type: 'platform-frontend', pattern: 'plugins/platform/src/**' },
      { type: 'worker-root', pattern: 'apps/execution-worker/src/**' },
      { type: 'broker-root', pattern: 'apps/token-broker/src/**' },
      { type: 'broker-root', pattern: 'apps/token-broker/dist/**' },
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
            from: { element: { type: 'token-broker-client' } },
            allow: { to: { element: { type: 'workflow-core' } } },
          },
          {
            from: {
              element: {
                types: [
                  'token-broker-external-testkit',
                  'token-broker-external-oidc',
                  'token-broker-external-vault',
                  'token-broker-external-aws',
                  'token-broker-external-gcp',
                  'token-broker-external-azure',
                ],
              },
            },
            allow: {
              to: {
                element: {
                  types: ['token-broker-client', 'workflow-core'],
                },
              },
            },
          },
          {
            from: { element: { type: 'token-broker-external-adapter-tests' } },
            allow: {
              to: {
                element: {
                  types: [
                    'token-broker-client',
                    'workflow-core',
                    'token-broker-external-testkit',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'token-broker-runtime' } },
            allow: { to: { element: { type: 'workflow-core' } } },
          },
          {
            from: { element: { type: 'token-broker-providers' } },
            allow: { to: { element: { types: ['workflow-core', 'token-broker-runtime'] } } },
          },
          {
            from: { element: { type: 'token-broker-kms-testkit' } },
            allow: { to: { element: { type: 'token-broker-runtime' } } },
          },
          {
            from: { element: { type: 'token-broker-kms-aws' } },
            allow: { to: { element: { type: 'token-broker-runtime' } } },
          },
          {
            from: { element: { type: 'token-broker-kms-gcp' } },
            allow: { to: { element: { type: 'token-broker-runtime' } } },
          },
          {
            from: { element: { type: 'token-broker-kms-azure' } },
            allow: { to: { element: { type: 'token-broker-runtime' } } },
          },
          {
            from: { element: { type: 'capability-adapter' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'token-broker-client',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'storage-postgres' } },
            allow: { to: { element: { types: ['workflow-core', 'token-broker-runtime'] } } },
          },
          {
            from: { element: { type: 'capability-tests' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'token-broker-client',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'adapter' } },
            allow: { to: { element: { types: ['workflow-core', 'reasoning-core'] } } },
          },
          {
            from: { element: { type: 'platform-backend' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'adapter',
                    'capability-adapter',
                    'token-broker-client',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'platform-backend-tests' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'adapter',
                    'capability-adapter',
                    'token-broker-client',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'prompt-context-backend' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'adapter',
                    'capability-adapter',
                    'token-broker-client',
                    'token-broker-external-oidc',
                    'token-broker-external-vault',
                    'token-broker-external-aws',
                    'token-broker-external-gcp',
                    'token-broker-external-azure',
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
                    'capability-adapter',
                    'token-broker-client',
                    'token-broker-external-oidc',
                    'token-broker-external-vault',
                    'token-broker-external-aws',
                    'token-broker-external-gcp',
                    'token-broker-external-azure',
                    'prompt-context-common',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'worker-tests' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'adapter',
                    'capability-adapter',
                    'token-broker-client',
                    'prompt-context-common',
                  ],
                },
              },
            },
          },
          {
            from: { element: { type: 'broker-root' } },
            allow: {
              to: {
                element: {
                  types: [
                    'workflow-core',
                    'reasoning-core',
                    'adapter',
                    'capability-adapter',
                    'storage-postgres',
                    'token-broker-client',
                    'token-broker-runtime',
                    'token-broker-providers',
                  ],
                },
              },
            },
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
      {
        patterns: [
          ioImportPattern,
          ...forbiddenCoreImports,
          {
            group: ['@ai-crew-suite/storage-postgres/broker'],
            message:
              'Only apps/token-broker may import the broker-only storage entrypoint.',
          },
          {
            regex:
              '^@ai-crew-suite/[^/]+/(src|dist|migrations|routes|private)(/.*)?$',
            message:
              'AI Crew Suite packages expose only exact package.json export-map entrypoints.',
          },
        ],
      },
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
            regex:
              '^@ai-crew-suite/[^/]+/(src|dist|migrations|routes|private)(/.*)?$',
            message:
              'AI Crew Suite packages expose only exact package.json export-map entrypoints.',
          },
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
          {
            regex:
              '^@ai-crew-suite/[^/]+/(src|dist|migrations|routes|private)(/.*)?$',
            message:
              'AI Crew Suite packages expose only exact package.json export-map entrypoints.',
          },
        ],
      },
    ],
  },
};

const tokenBrokerBoundarySettings = zoneRules.settings;
const tokenBrokerFixtureBoundaryRule = [
  'error',
  {
    default: 'allow',
    checkAllOrigins: true,
    policies: [
      {
        from: { file: { categories: 'token-broker-client' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/capability-adapter',
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'token-broker-runtime' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-client',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              '@aws-sdk/client-kms',
              '@google-cloud/kms',
              '@azure/keyvault-keys',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'token-broker-providers' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-client',
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/token-broker-kms-testkit',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              '@aws-sdk/*',
              '@google-cloud/*',
              '@azure/*',
              'jose',
              'openid-client',
              'simple-oauth2',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'capability-adapter' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'worker-root' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/token-broker',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'workflow-core' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
            ],
          },
        },
      },
      {
        from: {
          file: {
            categories: [
              'token-broker-external-testkit',
              'token-broker-external-oidc',
              'token-broker-external-vault',
              'token-broker-external-aws',
              'token-broker-external-gcp',
              'token-broker-external-azure',
            ],
          },
        },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/storage-postgres/broker',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/token-broker-external-testkit',
              '@ai-crew-suite/token-broker-external-oidc',
              '@ai-crew-suite/token-broker-external-vault',
              '@ai-crew-suite/token-broker-external-aws',
              '@ai-crew-suite/token-broker-external-gcp',
              '@ai-crew-suite/token-broker-external-azure',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'token-broker-kms-aws' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'token-broker-kms-gcp' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-azure',
            ],
          },
        },
      },
      {
        from: { file: { categories: 'token-broker-kms-azure' } },
        disallow: {
          dependency: {
            source: [
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
            ],
          },
        },
      },
    ],
  },
];

const tokenBrokerFixtureFiles = [
  { pattern: 'tests/architecture/token-broker/*/client-*', category: 'token-broker-client' },
  { pattern: 'tests/architecture/token-broker/*/token-client-*', category: 'token-broker-client' },
  { pattern: 'tests/architecture/token-broker/*/token-broker-client-*', category: 'token-broker-client' },
  { pattern: 'tests/architecture/token-broker/*/runtime-*', category: 'token-broker-runtime' },
  { pattern: 'tests/architecture/token-broker/*/providers-*', category: 'token-broker-providers' },
  { pattern: 'tests/architecture/token-broker/*/token-providers-*', category: 'token-broker-providers' },
  { pattern: 'tests/architecture/token-broker/*/external-testkit-*', category: 'token-broker-external-testkit' },
  { pattern: 'tests/architecture/token-broker/*/external-oidc-*', category: 'token-broker-external-oidc' },
  { pattern: 'tests/architecture/token-broker/*/external-vault-*', category: 'token-broker-external-vault' },
  { pattern: 'tests/architecture/token-broker/*/external-aws-*', category: 'token-broker-external-aws' },
  { pattern: 'tests/architecture/token-broker/*/external-gcp-*', category: 'token-broker-external-gcp' },
  { pattern: 'tests/architecture/token-broker/*/external-azure-*', category: 'token-broker-external-azure' },
  { pattern: 'tests/architecture/token-broker/*/kms-aws-*', category: 'token-broker-kms-aws' },
  { pattern: 'tests/architecture/token-broker/*/kms-gcp-*', category: 'token-broker-kms-gcp' },
  { pattern: 'tests/architecture/token-broker/*/kms-azure-*', category: 'token-broker-kms-azure' },
  { pattern: 'tests/architecture/token-broker/*/workflow-core-*', category: 'workflow-core' },
  { pattern: 'tests/architecture/token-broker/*/capability-*', category: 'capability-adapter' },
  { pattern: 'tests/architecture/token-broker/*/storage-*', category: 'storage-postgres' },
  { pattern: 'tests/architecture/token-broker/*/platform-backend-*', category: 'platform-backend' },
  { pattern: 'tests/architecture/token-broker/*/execution-worker-*', category: 'worker-root' },
  { pattern: 'tests/architecture/token-broker/*/app-*', category: 'broker-root' },
  { pattern: 'tests/architecture/token-broker/valid/token-broker-app-*', category: 'broker-root' },
];

const tokenBrokerBoundaryFixtures = {
  files: [
    'tests/architecture/token-broker/forbidden-imports/**/*.ts',
    'tests/architecture/token-broker/forbidden-deep-paths/**/*.ts',
    'tests/architecture/token-broker/valid/**/*.ts',
  ],
  plugins: { boundaries },
  settings: {
    'boundaries/elements': [
      ...tokenBrokerBoundarySettings['boundaries/elements'],
    ],
    'boundaries/files': tokenBrokerFixtureFiles,
  },
  rules: {
    'boundaries/dependencies': tokenBrokerFixtureBoundaryRule,
    '@typescript-eslint/consistent-type-imports': [
      'error',
      { prefer: 'type-imports' },
    ],
  },
};

const tokenBrokerBoundaryTests = {
  files: [
    'packages/**/src/**/__tests__/**/*.{ts,tsx}',
    'plugins/**/src/**/__tests__/**/*.{ts,tsx}',
    'apps/**/src/**/__tests__/**/*.{ts,tsx}',
  ],
  plugins: { boundaries },
  settings: tokenBrokerBoundarySettings,
  rules: {
    'boundaries/dependencies': zoneRules.rules['boundaries/dependencies'],
  },
};

const deepSubpathRestriction = {
  regex: '^@ai-crew-suite/[^/]+/(src|dist|migrations|routes|private)(/.*)?$',
  message: 'AI Crew Suite packages expose only exact package.json export-map entrypoints.',
};

const storageBrokerRestriction = {
  group: [
    '@ai-crew-suite/storage-postgres/broker',
  ],
  message: 'Only apps/token-broker may import the broker-only storage entrypoint.',
};

const storageBrokerSourceRestriction = {
  regex: '(^|/)packages/storage-postgres/src/broker(?:\\.[cm]?[jt]sx?)?$',
  message: 'Import the storage broker implementation only from the app-owned package entrypoint.',
};

const tokenBrokerClientRules = {
  files: [
    'packages/token-broker-client/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/client-*.ts',
    'tests/architecture/token-broker/**/token-client-*.ts',
    'tests/architecture/token-broker/**/token-broker-client-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          deepSubpathRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              '@aws-sdk/client-secrets-manager',
              '@google-cloud/secret-manager',
              '@azure/keyvault-secrets',
              '@azure/identity',
              '@ai-crew-suite/capability-adapter',
              '@ai-crew-suite/capability-adapter/broker',
              'node:crypto',
              'crypto',
              'express',
              'pg',
            ],
            message: 'The token broker client may depend only on workflow-core contracts.',
          },
          storageBrokerRestriction,
          storageBrokerSourceRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              'apps/token-broker',
            ],
            message: 'The token broker client cannot import its server composition root.',
          },
          {
            regex: '^(\\.\\.?/)+.*apps/token-broker(?:/.*)?$',
            message: 'The token broker client cannot import its server composition root.',
          },
          {
            regex: '^(\\.\\.?/)+.*(?:^|/)src/private(?:/.*)?$',
            message: 'The token broker client cannot use private source paths.',
          },
        ],
      },
    ],
  },
};

const tokenBrokerRuntimeRules = {
  files: [
    'packages/token-broker-runtime/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/runtime-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          deepSubpathRestriction,
          storageBrokerRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker-client',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/capability-adapter',
              '@ai-crew-suite/capability-adapter/broker',
              'express',
              'pg',
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              'apps/token-broker',
              '@ai-crew-suite/plugin-platform-backend',
              '@ai-crew-suite/execution-worker',
              '@aws-sdk/*',
              '@google-cloud/*',
              '@azure/*',
              '@aws-sdk/client-secrets-manager',
              '@google-cloud/secret-manager',
            ],
            message: 'The token broker runtime may depend only on workflow-core.',
          },
        ],
      },
    ],
  },
};

const tokenBrokerProvidersRules = {
  files: [
    'packages/token-broker-providers/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/providers-*.ts',
    'tests/architecture/token-broker/**/token-providers-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          deepSubpathRestriction,
          storageBrokerRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker-client',
              '@ai-crew-suite/capability-adapter',
              '@ai-crew-suite/capability-adapter/broker',
              'express',
              'pg',
              '@ai-crew-suite/token-broker',
              'apps/token-broker',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/token-broker-kms-testkit',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
            ],
            message: 'Token broker providers may depend only on runtime and workflow-core.',
          },
          {
            regex:
              '^(@aws-sdk/|@google-cloud/|@azure/|jose$|openid-client$|simple-oauth2$)',
            message:
              'Token broker providers use zero vendor, OAuth, or JWT SDK dependencies.',
          },
        ],
      },
    ],
  },
};

const tokenBrokerKmsPackageRules = {
  files: [
    'packages/token-broker-kms-aws/src/**/*.{ts,tsx}',
    'packages/token-broker-kms-gcp/src/**/*.{ts,tsx}',
    'packages/token-broker-kms-azure/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/kms-aws-*.ts',
    'tests/architecture/token-broker/**/kms-gcp-*.ts',
    'tests/architecture/token-broker/**/kms-azure-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          deepSubpathRestriction,
          storageBrokerRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/storage-postgres',
              '@ai-crew-suite/token-broker-client',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/token-broker-kms-aws',
              '@ai-crew-suite/token-broker-kms-gcp',
              '@ai-crew-suite/token-broker-kms-azure',
              'express',
              'pg',
            ],
            message:
              'KMS packages may depend on runtime only and cannot import another adapter or composition concern.',
          },
        ],
      },
    ],
  },
};

const externalAdapterNames = [
  '@ai-crew-suite/token-broker-external-testkit',
  '@ai-crew-suite/token-broker-external-oidc',
  '@ai-crew-suite/token-broker-external-vault',
  '@ai-crew-suite/token-broker-external-aws',
  '@ai-crew-suite/token-broker-external-gcp',
  '@ai-crew-suite/token-broker-external-azure',
];

const externalForbiddenInternalImports = [
  '@ai-crew-suite/token-broker-runtime',
  '@ai-crew-suite/token-broker-providers',
  '@ai-crew-suite/storage-postgres',
  '@ai-crew-suite/token-broker-kms-testkit',
  '@ai-crew-suite/token-broker-kms-aws',
  '@ai-crew-suite/token-broker-kms-gcp',
  '@ai-crew-suite/token-broker-kms-azure',
  '@ai-crew-suite/token-broker',
  '@ai-crew-suite/capability-adapter',
];

const cloudExternalSdks = [
  '@aws-sdk/client-secrets-manager',
  '@google-cloud/secret-manager',
  '@azure/keyvault-secrets',
  '@azure/identity',
];

const externalCommonRestrictionPatterns = [
  deepSubpathRestriction,
  storageBrokerRestriction,
  {
    group: externalForbiddenInternalImports,
    message:
      'External broker packages may depend only on token-broker-client and workflow-core.',
  },
  {
    group: [
      'express',
      'pg',
      'apps/token-broker',
    ],
    message:
      'External broker packages cannot import the broker server composition root or infrastructure.',
  },
];

const tokenBrokerExternalTestkitRules = {
  files: [
    'packages/token-broker-external-testkit/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/external-testkit-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          ...externalCommonRestrictionPatterns,
          {
            group: cloudExternalSdks,
            message: 'The external broker testkit owns no vendor cloud SDK.',
          },
          {
            group: externalAdapterNames.slice(1),
            message: 'The external broker testkit cannot import an adapter implementation.',
          },
        ],
      },
    ],
  },
};

function externalAdapterRestrictionPatterns(name, ownedSdkNames) {
  return [
    ...externalCommonRestrictionPatterns,
    {
      group: cloudExternalSdks.filter(
        sdk => !ownedSdkNames.includes(sdk),
      ),
      message:
        `The ${name.toUpperCase()} external adapter may use only its matching cloud SDK.`,
    },
    {
      group: externalAdapterNames.filter(
        packageName =>
          packageName !==
            `@ai-crew-suite/token-broker-external-${name}` &&
          packageName !== '@ai-crew-suite/token-broker-external-testkit',
      ),
      message: 'External broker adapters cannot import another adapter implementation.',
    },
  ];
}

function createExternalAdapterRules(name, ownedSdkNames) {
  const productionPatterns = [
    ...externalAdapterRestrictionPatterns(name, ownedSdkNames),
    {
      group: ['@ai-crew-suite/token-broker-external-testkit'],
      message: 'The external broker testkit is limited to adapter test files.',
    },
  ];
  return [
    {
      files: [
        `packages/token-broker-external-${name}/src/**/*.{ts,tsx}`,
        `tests/architecture/token-broker/**/external-${name}-*.ts`,
      ],
      ignores: [
        `packages/token-broker-external-${name}/src/**/__tests__/**`,
      ],
      rules: {
        'no-restricted-imports': [
          'error',
          { patterns: productionPatterns },
        ],
      },
    },
    {
      files: [
        `packages/token-broker-external-${name}/src/**/__tests__/**/*.{ts,tsx}`,
      ],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: externalAdapterRestrictionPatterns(name, ownedSdkNames),
          },
        ],
      },
    },
  ];
}

const tokenBrokerExternalOidcRules = createExternalAdapterRules('oidc', []);
const tokenBrokerExternalVaultRules = createExternalAdapterRules('vault', []);
const tokenBrokerExternalAwsRules = createExternalAdapterRules('aws', [
  '@aws-sdk/client-secrets-manager',
]);
const tokenBrokerExternalGcpRules = createExternalAdapterRules('gcp', [
  '@google-cloud/secret-manager',
]);
const tokenBrokerExternalAzureRules = createExternalAdapterRules('azure', [
  '@azure/keyvault-secrets',
  '@azure/identity',
]);

const capabilityAdapterRules = {
  files: [
    'packages/capability-adapter/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/capability-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          deepSubpathRestriction,
          storageBrokerRestriction,
          storageBrokerSourceRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/token-broker',
              '@ai-crew-suite/capability-adapter/broker',
              'apps/token-broker',
            ],
            message:
              'Capability adapter must use token-broker-client public ports, never broker runtime ownership.',
          },
        ],
      },
    ],
  },
};

const p8ProductionTypeSafetyRules = {
  files: [
    'apps/token-broker/src/**/*.ts',
    'packages/token-broker-runtime/src/contracts/storage.ts',
    'packages/token-broker-runtime/src/provider-instance/dispatch-guards.ts',
    'packages/storage-postgres/src/broker.ts',
    'packages/storage-postgres/src/w04.ts',
  ],
  ignores: ['apps/token-broker/src/**/__tests__/**'],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'Token broker P8 production must narrow boundaries with guards.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'Token broker P8 production must narrow boundaries with guards.',
      },
    ],
  },
};

const p8TestTypeSafetyRules = {
  files: [
    'packages/token-broker-providers/src/__tests__/**/*.ts',
    'packages/token-broker-runtime/src/__tests__/provider-instance-registry.test.ts',
    'packages/token-broker-runtime/src/__tests__/provider-dispatch-guards.test.ts',
    'packages/token-broker-runtime/src/__tests__/operation-timeout.test.ts',
    'packages/token-broker-runtime/src/__tests__/runtime-contracts.type-test.ts',
    'packages/token-broker-runtime/src/__tests__/p8-storage-contracts.type-test.ts',
    'packages/token-broker-providers/src/__tests__/service-credential-scope.test.ts',
    'packages/storage-postgres/src/__tests__/p8-lifecycle-custody.test.ts',
    'packages/storage-postgres/src/__tests__/**/*.ts',
    'packages/storage-postgres/src/tests/__tests__/**/*.ts',
    'apps/token-broker/src/__tests__/**/*.ts',
    'plugins/platform-backend/src/__tests__/startup.test.ts',
    'tests/architecture/token-broker/**/*.{ts,tsx}',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'Token broker P8 tests must use explicit types without assertions.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'Token broker P8 tests must use explicit types without assertions.',
      },
    ],
  },
};

const p9FrontendTypeSafetyRules = {
  files: [
    'plugins/platform/src/api/platform-client.ts',
    'plugins/platform/src/api/__tests__/platform-client.test.ts',
    'plugins/platform/src/components/ConnectionsPage.tsx',
    'plugins/platform/src/components/AwaitingReauthBanner.tsx',
    'plugins/platform/src/components/RunInspector.tsx',
    'plugins/platform/src/components/PlatformPage.tsx',
    'plugins/platform/src/components/__tests__/ConnectionsPage.test.tsx',
    'plugins/platform/src/components/__tests__/AwaitingReauthBanner.test.tsx',
    'plugins/platform/src/components/__tests__/RunInspector.test.tsx',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'P9 frontend code must narrow boundaries with type guards.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'P9 frontend code must narrow boundaries with type guards.',
      },
    ],
  },
};

const p9BackendTypeSafetyRules = {
  files: [
    'plugins/platform-backend/src/oauth/**/*.ts',
    'plugins/platform-backend/src/routes/connections-routes.ts',
    'plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts',
    'plugins/platform-backend/src/token-broker-config.ts',
    'plugins/platform-backend/src/__tests__/token-broker-config.test.ts',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'P9 backend code must narrow boundaries with type guards.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'P9 backend code must narrow boundaries with type guards.',
      },
    ],
  },
};

const p10TypeSafetyRules = {
  files: [
    'packages/token-broker-external-*/src/**/*.{ts,tsx}',
    'packages/token-broker-client/src/external-broker-registration.ts',
    'packages/token-broker-client/src/outbound-http.ts',
    'packages/token-broker-client/src/__tests__/external-broker-registration.test.ts',
    'packages/token-broker-client/src/__tests__/external-bundle.type-test.ts',
    'packages/token-broker-client/src/__tests__/outbound-external-http.test.ts',
    'packages/token-broker-client/src/__tests__/package-boundaries.test.ts',
    'plugins/platform-backend/src/plugin.ts',
    'plugins/platform-backend/src/token-broker-config.ts',
    'plugins/platform-backend/src/routes/connections-routes.ts',
    'plugins/platform-backend/src/__tests__/external-broker-startup.test.ts',
    'plugins/platform-backend/src/__tests__/startup.test.ts',
    'plugins/platform-backend/src/__tests__/token-broker-config.test.ts',
    'plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts',
    'apps/execution-worker/src/main.ts',
    'apps/execution-worker/src/start.ts',
    'apps/execution-worker/src/__tests__/start.test.ts',
    'apps/execution-worker/src/__tests__/token-broker-wiring.test.ts',
    'plugins/platform/src/api/platform-client.ts',
    'plugins/platform/src/api/__tests__/platform-client.test.ts',
    'plugins/platform/src/components/ConnectionsPage.tsx',
    'plugins/platform/src/components/AwaitingReauthBanner.tsx',
    'plugins/platform/src/components/RunInspector.tsx',
    'plugins/platform/src/components/__tests__/ConnectionsPage.test.tsx',
    'plugins/platform/src/components/__tests__/AwaitingReauthBanner.test.tsx',
    'plugins/platform/src/components/__tests__/RunInspector.test.tsx',
    'plugins/platform/src/i18n/platform-messages.ts',
    'plugins/platform/src/i18n/__tests__/platform-messages.test.ts',
    'plugins/platform/src/index.ts',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'P10 code must narrow boundaries with guards instead of assertions.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'P10 code must narrow boundaries with guards instead of assertions.',
      },
    ],
  },
};

const p11TokenBrokerTypeSafetyRules = {
  files: [
    'packages/capability-adapter/src/**/*.{ts,tsx}',
    'packages/workflow-core/src/governance/**/*.{ts,tsx}',
    'packages/token-broker-client/src/**/*.{ts,tsx}',
    'packages/token-broker-runtime/src/**/*.{ts,tsx}',
    'packages/token-broker-providers/src/**/*.{ts,tsx}',
    'packages/token-broker-kms-*/src/**/*.{ts,tsx}',
    'packages/token-broker-external-*/src/**/*.{ts,tsx}',
    'packages/storage-postgres/src/broker.ts',
    'packages/storage-postgres/src/w04.ts',
    'packages/storage-postgres/src/**/__tests__/**/*.ts',
    'apps/token-broker/src/**/*.{ts,tsx}',
    'apps/execution-worker/src/**/*.{ts,tsx}',
    'plugins/platform-backend/src/token-broker-config.ts',
    'plugins/platform-backend/src/routes/connections-routes.ts',
    'plugins/platform-backend/src/**/__tests__/token-broker-config.test.ts',
    'plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts',
    'tests/architecture/token-broker/**/*.{ts,tsx}',
    'tests/release-gates/**/*.{ts,tsx,mjs,js}',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'P11 token-broker code must narrow values with guards, not assertions.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'P11 token-broker code must narrow values with guards, not assertions.',
      },
      {
        selector:
          'ImportDeclaration[source.value="@ai-crew-suite/workflow-core"] ImportSpecifier[imported.name="consumeSecretEnvelope"]',
        message:
          'SecretEnvelope consumption is isolated to the two approved production consumers.',
      },
    ],
  },
};

const p11ApprovedSecretConsumersTypeSafetyRules = {
  files: [
    'packages/capability-adapter/src/safe-execution.ts',
    'apps/token-broker/src/wire-lease.ts',
  ],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    'no-restricted-syntax': [
      'error',
      {
        selector: 'TSAsExpression',
        message: 'P11 token-broker code must narrow values with guards, not assertions.',
      },
      {
        selector: 'TSTypeAssertion',
        message: 'P11 token-broker code must narrow values with guards, not assertions.',
      },
    ],
  },
};

const p11SecretConsumerIsolationRules = {
  files: [
    'packages/**/*.{ts,tsx,mjs,js}',
    'apps/**/*.{ts,tsx,mjs,js}',
    'plugins/**/*.{ts,tsx,mjs,js}',
    'tests/**/*.{ts,tsx,mjs,js}',
  ],
  ignores: [
    'packages/capability-adapter/src/**/*.{ts,tsx}',
    'packages/workflow-core/src/governance/**/*.{ts,tsx}',
    'packages/token-broker-client/src/**/*.{ts,tsx}',
    'packages/token-broker-runtime/src/**/*.{ts,tsx}',
    'packages/token-broker-providers/src/**/*.{ts,tsx}',
    'packages/token-broker-kms-*/src/**/*.{ts,tsx}',
    'packages/token-broker-external-*/src/**/*.{ts,tsx}',
    'packages/storage-postgres/src/broker.ts',
    'packages/storage-postgres/src/w04.ts',
    'packages/storage-postgres/src/**/__tests__/**/*.ts',
    'apps/token-broker/src/**/*.{ts,tsx}',
    'apps/execution-worker/src/**/*.{ts,tsx}',
    'plugins/platform-backend/src/token-broker-config.ts',
    'plugins/platform-backend/src/routes/connections-routes.ts',
    'plugins/platform-backend/src/**/__tests__/token-broker-config.test.ts',
    'plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts',
    'tests/architecture/token-broker/**/*.{ts,tsx}',
    'tests/release-gates/**/*.{ts,tsx,mjs,js}',
  ],
  rules: {
    'no-restricted-syntax': [
      'error',
      {
        selector:
          'ImportDeclaration[source.value="@ai-crew-suite/workflow-core"] ImportSpecifier[imported.name="consumeSecretEnvelope"]',
        message:
          'SecretEnvelope consumption is isolated to the two approved production consumers.',
      },
    ],
  },
};

const storagePostgresRules = {
  files: [
    'packages/storage-postgres/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/storage-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [deepSubpathRestriction],
      },
    ],
  },
};

const storageBrokerConsumerRules = {
  files: [
    'plugins/platform-backend/src/**/*.{ts,tsx}',
    'apps/execution-worker/src/**/*.{ts,tsx}',
    'packages/backend/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/platform-backend-*.ts',
    'tests/architecture/token-broker/**/execution-worker-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [storageBrokerRestriction, deepSubpathRestriction],
      },
    ],
  },
};

const executionWorkerBrokerRules = {
  files: [
    'apps/execution-worker/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/**/execution-worker-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          storageBrokerRestriction,
          deepSubpathRestriction,
          {
            group: [
              '@ai-crew-suite/token-broker-runtime',
              '@ai-crew-suite/token-broker-providers',
              '@ai-crew-suite/token-broker',
            ],
            message:
              'Execution-worker capability composition cannot import broker implementations.',
          },
        ],
      },
    ],
  },
};

const brokerStorageBoundaryRules = {
  files: [
    'packages/**/src/**/*.{ts,tsx}',
    'plugins/**/src/**/*.{ts,tsx}',
    'apps/**/src/**/*.{ts,tsx}',
  ],
  ignores: [
    'apps/token-broker/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/valid/token-broker-app-imports-storage-broker.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          storageBrokerRestriction,
          storageBrokerSourceRestriction,
        ],
      },
    ],
  },
};

const otherPackageDeepPathRules = {
  files: [
    'packages/**/src/**/*.{ts,tsx}',
    'plugins/**/src/**/*.{ts,tsx}',
    'apps/**/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/forbidden-deep-paths/**/*.ts',
  ],
  ignores: [
    'packages/workflow-core/src/**/*.{ts,tsx}',
    'packages/reasoning-core/src/**/*.{ts,tsx}',
    'packages/token-broker-client/src/**/*.{ts,tsx}',
    'packages/token-broker-runtime/src/**/*.{ts,tsx}',
    'packages/token-broker-providers/src/**/*.{ts,tsx}',
    'packages/capability-adapter/src/**/*.{ts,tsx}',
    'packages/storage-postgres/src/**/*.{ts,tsx}',
    'packages/backend/src/**/*.{ts,tsx}',
    'plugins/platform-backend/src/**/*.{ts,tsx}',
    'plugins/prompt-context-common/src/**/*.{ts,tsx}',
    'apps/execution-worker/src/**/*.{ts,tsx}',
    'tests/architecture/token-broker/forbidden-deep-paths/capability-*.ts',
    'tests/architecture/token-broker/forbidden-deep-paths/storage-*.ts',
    'tests/architecture/token-broker/forbidden-deep-paths/token-client-*.ts',
    'tests/architecture/token-broker/forbidden-deep-paths/token-providers-*.ts',
  ],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          deepSubpathRestriction,
          storageBrokerSourceRestriction,
          {
            regex: '^(\\.\\.?/)?apps/token-broker/src(/.*)?$',
            message: 'Composition-root internals cannot be imported by another package.',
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
  tokenBrokerBoundaryFixtures,
  tokenBrokerClientRules,
  tokenBrokerRuntimeRules,
  tokenBrokerProvidersRules,
  tokenBrokerKmsPackageRules,
  tokenBrokerExternalTestkitRules,
  ...tokenBrokerExternalOidcRules,
  ...tokenBrokerExternalVaultRules,
  ...tokenBrokerExternalAwsRules,
  ...tokenBrokerExternalGcpRules,
  ...tokenBrokerExternalAzureRules,
  capabilityAdapterRules,
  storagePostgresRules,
  tokenBrokerBoundaryTests,
  p8ProductionTypeSafetyRules,
  p8TestTypeSafetyRules,
  p9BackendTypeSafetyRules,
  p9FrontendTypeSafetyRules,
  p10TypeSafetyRules,
  storageBrokerConsumerRules,
  executionWorkerBrokerRules,
  brokerStorageBoundaryRules,
  otherPackageDeepPathRules,
  zoneA,
  zoneB,
  promptContextCommon,
  p11TokenBrokerTypeSafetyRules,
  p11ApprovedSecretConsumersTypeSafetyRules,
  p11SecretConsumerIsolationRules,
];
