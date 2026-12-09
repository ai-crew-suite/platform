# Run the gated PostgreSQL RLS & monotonic-trigger integration suite
#RUN_PG_TESTS=1 \
#PG_TEST_ADMIN_URL='postgres://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench' \
#PG_TEST_APP_URL='postgres://app_runtime:app_runtime_secret_pass@127.0.0.1:15432/postgres_workbench' \
#PG_TEST_BROKER_URL='postgres://token_broker:token_broker_secret_pass@127.0.0.1:15432/postgres_workbench' \
#yarn workspace @ai-crew-suite/storage-postgres test:unit src/tests/__tests__/postgres.integration.test.ts

# Run the live `WB36` release-gate & `CD-15` evidence suite
RUN_WB36_E2E=1 \
WB36_POSTGRES_URL='postgres://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench' \
WB36_TEMPORAL_ADDRESS='127.0.0.1:7233' \
yarn test:release-gates:workbench
