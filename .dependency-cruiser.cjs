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
      from: {
        path: '^(packages/workflow-core/src|tests/architecture/token-broker/forbidden-imports/workflow-core-)',
      },
      to: {
        path: '^(packages/reasoning-core|packages/[^/]+-adapter|packages/token-broker-(client|runtime|providers|kms-(aws|gcp|azure))|@ai-crew-suite/token-broker-(client|runtime|providers|kms-(aws|gcp|azure))$|plugins/|apps/)',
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
      name: 'p9-backstage-no-broker-private-or-kms-imports',
      severity: 'error',
      comment:
        'P9 Backstage browser code consumes only public client contracts and root storage, never broker implementations or KMS custody.',
      from: { path: '^plugins/(platform|platform-backend)/src' },
      to: {
        path:
          '^(@ai-crew-suite/storage-postgres/broker|@ai-crew-suite/token-broker-(runtime|providers|kms-(aws|gcp|azure|testkit))|@aws-sdk/|@google-cloud/|@azure/)|(^|/)apps/token-broker/src(/|$)',
      },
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
    {
      name: 'token-broker-client-dag',
      severity: 'error',
      comment:
        'The client package may depend only on workflow-core and cannot reach runtime, providers, server, storage, or I/O frameworks.',
      from: {
        path: '^(packages/token-broker-client/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/(client-|token-client-))',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?(token-broker-(runtime|providers|kms-(aws|gcp|azure))|capability-adapter)(/|$)|^@ai-crew-suite/token-broker$|(^|/)apps/token-broker(/|$)|^(@ai-crew-suite/storage-postgres/broker|node:crypto$)|(^|/)node_modules/(express|pg)(/|$)',
      },
    },
    {
      name: 'token-broker-runtime-dag',
      severity: 'error',
      comment:
        'The runtime package may depend only on workflow-core and cannot reach clients, providers, adapters, applications, storage custody, Express, or PostgreSQL.',
      from: {
        path: '^(packages/token-broker-runtime/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/runtime-)',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?(token-broker-client|token-broker-providers|token-broker-kms-(aws|gcp|azure)|capability-adapter|storage-postgres)(/|$)|^@ai-crew-suite/token-broker$|(^|/)(apps/token-broker|plugins/platform-backend|apps/execution-worker)(/|$)|(^|/)node_modules/(express|pg)(/|$)|(@aws-sdk|@google-cloud|@azure|aws-sdk-client-kms|google-cloud-kms|azure-keyvault-keys)',
      },
    },
    {
      name: 'token-broker-providers-dag',
      severity: 'error',
      comment:
        'Provider implementations may depend only on runtime and workflow-core, never on clients, applications, Express, PostgreSQL, or broker storage.',
      from: {
        path: '^(packages/token-broker-providers/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/(providers-|token-providers-))',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?(token-broker-client|token-broker-kms-(testkit|aws|gcp|azure)|capability-adapter|storage-postgres)(/|$)|^@ai-crew-suite/token-broker$|(^|/)apps/token-broker(/|$)|(^|/)node_modules/(express|pg|jose|openid-client|simple-oauth2)(/|$)|(^|/)(@aws-sdk|@google-cloud|@azure)(/|$)',
      },
    },
    {
      name: 'capability-shim-no-provider-implementations',
      severity: 'error',
      comment:
        'The compatibility shim and capability sources cannot reach OAuth provider implementation code.',
      from: {
        path: '^packages/capability-adapter/src',
      },
      to: {
        path: '^@ai-crew-suite/token-broker-providers$|^packages/token-broker-providers/',
      },
    },
    {
      name: 'token-broker-providers-composition-root-only',
      severity: 'error',
      comment:
        'Only apps/token-broker may compose the provider package implementation.',
      from: {
        path: '^(packages|plugins|apps)/',
        pathNot:
          '^(packages/token-broker-providers/src|apps/token-broker/src)',
      },
      to: {
        path: '^@ai-crew-suite/token-broker-providers$|^packages/token-broker-providers/',
      },
    },
    {
      name: 'token-broker-kms-aws-dag',
      severity: 'error',
      comment:
        'The AWS adapter may depend on runtime and its AWS SDK ecosystem only.',
      from: {
        path: '^(packages/token-broker-kms-aws/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/kms-aws-)',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?(token-broker-client|token-broker-providers|storage-postgres|token-broker-kms-(gcp|azure)|token-broker)(/|$)|^apps/token-broker(/|$)|(^|/)node_modules/(express|pg)(/|$)|^(@google-cloud|@azure)/',
      },
    },
    {
      name: 'token-broker-kms-gcp-dag',
      severity: 'error',
      comment:
        'The GCP adapter may depend on runtime and its GCP SDK ecosystem only.',
      from: {
        path: '^(packages/token-broker-kms-gcp/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/kms-gcp-)',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?(token-broker-client|token-broker-providers|storage-postgres|token-broker-kms-(aws|azure)|token-broker)(/|$)|^apps/token-broker(/|$)|(^|/)node_modules/(express|pg)(/|$)|^(@aws-sdk|@azure)/',
      },
    },
    {
      name: 'token-broker-kms-azure-dag',
      severity: 'error',
      comment:
        'The Azure adapter may depend on runtime and its Azure SDK ecosystem only.',
      from: {
        path: '^(packages/token-broker-kms-azure/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/kms-azure-)',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?(token-broker-client|token-broker-providers|storage-postgres|token-broker-kms-(aws|gcp)|token-broker)(/|$)|^apps/token-broker(/|$)|(^|/)node_modules/(express|pg)(/|$)|^(@aws-sdk|@google-cloud)/',
      },
    },
    {
      name: 'token-broker-external-adapter-dag',
      severity: 'error',
      comment:
        'External adapters may depend only on token-broker-client and workflow-core, never broker internals, storage, KMS, or another adapter.',
      from: {
        path:
          '^(packages/token-broker-external-(oidc|vault|aws|gcp|azure)/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-(oidc|vault|aws|gcp|azure)-)',
      },
      to: {
        path:
          '(^|/)(@ai-crew-suite/)?(token-broker-(runtime|providers|kms-(testkit|aws|gcp|azure))|storage-postgres|capability-adapter)(/|$)|^@ai-crew-suite/token-broker$|^apps/token-broker(/|$)|(^|/)node_modules/(express|pg)(/|$)',
      },
    },
    {
      name: 'token-broker-external-cross-adapter-ban',
      severity: 'error',
      comment: 'External adapter implementations cannot import another external adapter or the testkit.',
      from: { path: '^(packages/token-broker-external-oidc/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-oidc-)' },
      to: { path: '^(packages/token-broker-external-(testkit|vault|aws|gcp|azure)/)' },
    },
    {
      name: 'token-broker-external-cross-adapter-ban',
      severity: 'error',
      comment: 'External adapter implementations cannot import another external adapter or the testkit.',
      from: { path: '^(packages/token-broker-external-vault/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-vault-)' },
      to: { path: '^(packages/token-broker-external-(testkit|oidc|aws|gcp|azure)/)' },
    },
    {
      name: 'token-broker-external-cross-adapter-ban',
      severity: 'error',
      comment: 'External adapter implementations cannot import another external adapter or the testkit.',
      from: { path: '^(packages/token-broker-external-aws/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-aws-)' },
      to: { path: '^(packages/token-broker-external-(testkit|oidc|vault|gcp|azure)/)' },
    },
    {
      name: 'token-broker-external-cross-adapter-ban',
      severity: 'error',
      comment: 'External adapter implementations cannot import another external adapter or the testkit.',
      from: { path: '^(packages/token-broker-external-gcp/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-gcp-)' },
      to: { path: '^(packages/token-broker-external-(testkit|oidc|vault|aws|azure)/)' },
    },
    {
      name: 'token-broker-external-cross-adapter-ban',
      severity: 'error',
      comment: 'External adapter implementations cannot import another external adapter or the testkit.',
      from: { path: '^(packages/token-broker-external-azure/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-azure-)' },
      to: { path: '^(packages/token-broker-external-(testkit|oidc|vault|aws|gcp)/)' },
    },
    {
      name: 'token-broker-external-testkit-dag',
      severity: 'error',
      comment:
        'The shared external conformance testkit may use only public client and workflow contracts.',
      from: {
        path:
          '^(packages/token-broker-external-testkit/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-testkit-)',
      },
      to: {
        path:
          '(^|/)(@ai-crew-suite/)?(token-broker-(runtime|providers|kms-(testkit|aws|gcp|azure)|external-(oidc|vault|aws|gcp|azure))|storage-postgres|capability-adapter)(/|$)|^@ai-crew-suite/token-broker$|^apps/token-broker(/|$)|(^|/)node_modules/(express|pg)(/|$)',
      },
    },
    {
      name: 'token-broker-external-aws-vendor-sdk-owner',
      severity: 'error',
      comment: 'Only the AWS external adapter may own the AWS Secrets Manager SDK.',
      from: {
        path:
          '^(packages/token-broker-external-(oidc|vault|gcp|azure|testkit)/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-(oidc|vault|gcp|azure|testkit)-)',
      },
      to: { path: '(^|/)@aws-sdk/client-secrets-manager(/|$)' },
    },
    {
      name: 'token-broker-external-gcp-vendor-sdk-owner',
      severity: 'error',
      comment: 'Only the GCP external adapter may own the GCP Secret Manager SDK.',
      from: {
        path:
          '^(packages/token-broker-external-(oidc|vault|aws|azure|testkit)/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-(oidc|vault|aws|azure|testkit)-)',
      },
      to: { path: '(^|/)@google-cloud/secret-manager(/|$)' },
    },
    {
      name: 'token-broker-external-azure-vendor-sdk-owner',
      severity: 'error',
      comment: 'Only the Azure external adapter may own the Azure Secrets SDKs.',
      from: {
        path:
          '^(packages/token-broker-external-(oidc|vault|aws|gcp|testkit)/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/external-(oidc|vault|aws|gcp|testkit)-)',
      },
      to: { path: '(^|/)@azure/(keyvault-secrets|identity)(/|$)' },
    },
    {
      name: 'token-broker-client-runtime-external-vendor-sdk-ban',
      severity: 'error',
      comment:
        'Client and runtime packages must remain neutral and own no external Secrets Manager SDK.',
      from: {
        path:
          '^(packages/token-broker-(client|runtime)/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/(client-|token-client-|runtime-))',
      },
      to: {
        path:
          '(^|/)(@aws-sdk/client-secrets-manager|@google-cloud/secret-manager|@azure/(keyvault-secrets|identity))(/|$)',
      },
    },
    {
      name: 'token-broker-external-composition-root-only',
      severity: 'error',
      comment:
        'Only the execution-worker composition root may import official external adapter package roots.',
      from: {
        path:
          '^(packages|plugins|apps|tests/architecture/token-broker)/',
        pathNot:
          '^(apps/execution-worker/src|packages/token-broker-external-(testkit|oidc|vault|aws|gcp|azure)/src|tests/architecture/token-broker/((?:forbidden-imports|forbidden-deep-paths|valid)/(?:execution-worker-|external-)))',
      },
      to: {
        path:
          '(^|/)(@ai-crew-suite/)?token-broker-external-(oidc|vault|aws|gcp|azure)(/|$)',
      },
    },
    {
      name: 'token-broker-kms-composition-root-only',
      severity: 'error',
      comment:
        'Only apps/token-broker may compose vendor KMS adapter package roots.',
      from: {
        path: '^(packages|plugins|apps|tests/architecture/token-broker)',
        pathNot:
          '^(apps/token-broker/src|packages/token-broker-kms-(aws|gcp|azure)/src|tests/architecture/token-broker/valid/token-broker-app-)',
      },
      to: {
        path: '^(@ai-crew-suite/token-broker-kms-(aws|gcp|azure)|packages/token-broker-kms-(aws|gcp|azure)/src/index\\.ts)(/|$)',
      },
    },
    {
      name: 'capability-adapter-no-broker-private',
      severity: 'error',
      comment:
        'Capability adapter cannot own broker runtime/provider implementation or depend on the broker application.',
      from: {
        path: '^(packages/capability-adapter/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/capability-)',
        pathNot: '^packages/capability-adapter/src/broker/index\\.ts$',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?token-broker-(runtime|providers)(/|$)|^@ai-crew-suite/token-broker$|(^|/)apps/token-broker(/|$)',
      },
    },
    {
      name: 'execution-worker-broker-private',
      severity: 'error',
      comment:
        'The execution worker is a capability composition root and cannot depend on broker runtime, provider, or application implementations.',
      from: {
        path: '^(apps/execution-worker/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)/execution-worker-)',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?token-broker-(runtime|providers)(/|$)|^@ai-crew-suite/token-broker$|(^|/)apps/token-broker(/|$)',
      },
    },
    {
      name: 'p2-public-package-roots',
      severity: 'error',
      comment:
        'P2 worker composition may use public package roots, never package implementation paths.',
      from: {
        path: '^(apps/execution-worker/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths)/execution-worker-)',
      },
      to: {
        path: '^packages/(capability-adapter|token-broker-client|workflow-core)/src/',
        pathNot:
          '^packages/(?:capability-adapter|token-broker-client|workflow-core)/src/index\\.ts$',
      },
    },
    {
      name: 'capability-adapter-public-package-roots',
      severity: 'error',
      comment:
        'Capability adapter egress may use public client and workflow-core roots, never their implementation paths.',
      from: {
        path: '^(packages/capability-adapter/src|tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths)/capability-)',
      },
      to: {
        path: '^packages/(token-broker-client|workflow-core)/src/',
        pathNot:
          '^packages/(?:token-broker-client|workflow-core)/src/index\\.ts$',
      },
    },
    {
      name: 'broker-storage-subpath-allowlist',
      severity: 'error',
      comment:
        'Only the token broker composition root may import the ADR-022 broker storage entrypoint.',
      from: {
        path: '^(packages|plugins|apps|tests/architecture/token-broker)',
        pathNot:
          '^(apps/token-broker/src|packages/storage-postgres/src/__tests__/.*broker.*\\.ts$|tests/architecture/token-broker/valid/token-broker-app-imports-storage-broker\\.ts$)',
      },
      to: {
        path: '^(@ai-crew-suite/storage-postgres/broker|packages/storage-postgres/src/broker\\.ts)$',
      },
    },
    {
      name: 'broker-implementation-deep-paths',
      severity: 'error',
      comment:
        'Broker package implementation, migration, private route, and private provider paths are never public entrypoints.',
      from: {
        path: '^tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths|valid)',
      },
      to: {
        path: '(^|/)(@ai-crew-suite/)?token-broker-(client|runtime|providers|kms-aws|kms-gcp|kms-azure|external-(testkit|oidc|vault|aws|gcp|azure))/(src|dist|private|routes|migrations)(/|$)|^(@ai-crew-suite/storage-postgres/(migrations|private|routes)|@ai-crew-suite/capability-adapter/broker/private)(/|$)|(^|/)apps/token-broker/src/(private|routes)(/|$)|(^|/)apps/token-broker/src/main\\.(ts|js)$',
      },
    },
    {
      name: 'broker-manifest-export-closedness',
      severity: 'error',
      comment:
        'Package manifest validation is authoritative; dependency resolution must never accept a non-exported source or dist subpath.',
      from: {
        path: '^(packages|plugins|apps|tests/architecture/token-broker)',
      },
      to: {
        path: '^@ai-crew-suite/[^/]+/(src|dist|migrations|routes|private)(/|$)',
        couldNotResolve: true,
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude:
      '^(tests/architecture/token-broker/(forbidden-imports|forbidden-deep-paths))/',
    includeOnly: {
      path: '^(packages|plugins|apps|tests/architecture/token-broker)/',
    },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    },
  },
};
