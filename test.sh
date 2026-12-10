# Run the gated PostgreSQL RLS & monotonic-trigger integration suite
#RUN_PG_TESTS=1 \
#PG_TEST_ADMIN_URL='postgres://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench' \
#PG_TEST_APP_URL='postgres://app_runtime:app_runtime_secret_pass@127.0.0.1:15432/postgres_workbench' \
#PG_TEST_BROKER_URL='postgres://token_broker:token_broker_secret_pass@127.0.0.1:15432/postgres_workbench' \
#yarn workspace @ai-crew-suite/storage-postgres test:unit src/tests/__tests__/postgres.integration.test.ts

# Run the live `WB36` release-gate & `CD-15` evidence suite
#RUN_WB36_E2E=1 \
#WB36_POSTGRES_URL='postgres://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench' \
#WB36_TEMPORAL_ADDRESS='127.0.0.1:7233' \
#yarn test:release-gates:workbench

export AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN="$(openssl rand -hex 32)"

export AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN="df62075a7ba32b3bf3b1167d2deaa7f20a44d915efce7f851341ad4858f31d63"
export DATABASE_URL="postgres://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench"
export TEMPORAL_ADDRESS="127.0.0.1:7233"
export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:4318"

export TOKEN_BROKER_DATABASE_URL="postgres://token_broker:token_broker_secret_pass@127.0.0.1:15432/postgres_workbench"
#export TOKEN_BROKER_INTERNAL_SERVICE_TOKEN="$(openssl rand -hex 32)"
export TOKEN_BROKER_INTERNAL_SERVICE_TOKEN="4fc20f00c1ab4405dabb28708689127f8367da68996feaae9404560a0850162a"
export TOKEN_BROKER_PORT=7010
# The break-glass token must differ from the internal service token.
#export TOKEN_BROKER_BREAK_GLASS_TOKEN="$(openssl rand -base64 48)"
export TOKEN_BROKER_BREAK_GLASS_TOKEN="tFHPhaz+fB9wTqGyScqPsHWAqSvdy1LsRORfuJJ1P0pbUVzAPTJiZUjUR3sKbzoH"
NODE_ENV=development yarn workspace @ai-crew-suite/token-broker start

# B2 Token Broker: NODE_ENV=development yarn workspace @ai-crew-suite/token-broker start
# Dedicated Execution Worker: NODE_ENV=development yarn workspace @ai-crew-suite/execution-worker start
# Backstage Backend Host: NODE_ENV=development yarn dev:backend
# Backstage Frontend App (http://localhost:3000/ai-crew-suite): NODE_ENV=development yarn dev:app
