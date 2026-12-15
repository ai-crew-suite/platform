module.exports = {
  forbidden: [
    {
      name: 'zone-a-no-framework-or-driver-imports',
      severity: 'error',
      comment:
        'Zone A is portable. Move framework, worker, driver, and model dependencies to their adapter or composition root.',
      from: { path: '^packages/workflow-core/src' },
      to: {
        path: '(^|/)(@backstage|@temporalio|@ai-sdk|ai|express|react|pg|postgres|knex|ioredis|better-sqlite3)(/|$)|^node:',
      },
    },
    {
      name: 'zone-a-only-approved-external-contracts',
      severity: 'error',
      comment:
        'Zone A may use only @standard-schema/spec and @opentelemetry/api as external contracts.',
      from: { path: '^packages/workflow-core/src' },
      to: {
        dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-bundled'],
        pathNot: '^(@standard-schema/spec|@opentelemetry/api)(/|$)',
      },
    },
    {
      name: 'zone-a-no-upward-imports',
      severity: 'error',
      comment: 'Zone A cannot import Zones B, C, or D; move the dependency into the relevant adapter.',
      from: { path: '^packages/workflow-core/src' },
      to: {
        path: '^(packages/reasoning-core|packages/[^/]+-adapter|plugins/|apps/)',
      },
    },
    {
      name: 'zone-b-only-provider-neutral-type-dependencies',
      severity: 'error',
      comment:
        'Zone B may import Zone A and provider-neutral AI SDK types only; move runtime/provider imports into the model adapter.',
      from: { path: '^packages/reasoning-core/src' },
      to: {
        dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-bundled'],
        pathNot: '^(@opentelemetry/api|ai|@ai-sdk/provider)(/|$)',
      },
    },
    {
      name: 'zone-b-no-upward-imports',
      severity: 'error',
      comment: 'Zone B cannot import Zones C or D; move the dependency into an adapter.',
      from: { path: '^packages/reasoning-core/src' },
      to: { path: '^(packages/[^/]+-adapter|plugins/|apps/)' },
    },
    {
      name: 'zone-c-no-upward-imports',
      severity: 'error',
      comment: 'Zone C adapters may depend on Zones A and B, not composition roots in Zone D.',
      from: { path: '^(packages/[^/]+-adapter|plugins/[^/]+/src)' },
      to: { path: '^apps/' },
    },
    {
      name: 'platform-backend-temporal-client-only',
      severity: 'error',
      comment:
        'The Backstage backend may import @temporalio/client only; worker code belongs in apps/execution-worker.',
      from: { path: '^plugins/platform-backend/src' },
      to: {
        path: '(^|/)@temporalio/(?!client(?:/|$))',
      },
    },
    {
      name: 'prompt-context-common-isomorphic',
      severity: 'error',
      comment:
        'Prompt-context common is shared with browsers and cannot import Node or Backstage backend implementation packages.',
      from: { path: '^plugins/prompt-context-common/src' },
      to: {
        path: '(^|/)node:|(^|/)@backstage/backend-|^express$|^pg$',
      },
    },
    {
      name: 'no-composition-root-to-composition-root-imports',
      severity: 'error',
      comment:
        'Zone D composition roots must not import code from another Zone D process; communicate through explicit contracts.',
      from: { path: '^apps/execution-worker/src' },
      to: { path: '^apps/token-broker/src' },
    },
    {
      name: 'no-token-broker-to-worker-imports',
      severity: 'error',
      comment:
        'The token broker must not import execution-worker code or poll Temporal.',
      from: { path: '^apps/token-broker/src' },
      to: { path: '^apps/execution-worker/src' },
    },
    {
      name: 'no-platform-backend-worker-dependencies',
      severity: 'error',
      comment:
        'The client-only Backstage backend cannot import the Temporal worker or handler bundles.',
      from: { path: '^plugins/platform-backend/src' },
      to: { path: '(^|/)(@temporalio/worker|execution-worker|handler-bundle)(/|$)' },
    },
    {
      name: 'backstage-host-no-worker-or-broker-imports',
      severity: 'error',
      comment:
        'The Backstage host communicates with worker and broker processes through plugin contracts, not their implementations.',
      from: { path: '^packages/backend/src' },
      to: {
        path: '^(@temporalio/worker|@ai-crew-suite/execution-worker|@ai-crew-suite/storage-postgres/broker|@ai-crew-suite/capability-adapter/broker)(/|$)',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: '(^|/)__tests__/',
    includeOnly: {
      path: '^(packages|plugins|apps)/',
    },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    },
  },
};
