# Backstage backend host

`@ai-crew-suite/backend` is the Zone D Backstage New Backend System composition
root. It registers the AI Crew Suite platform backend, Backstage auth, catalog,
and permission services, with a default-deny permission policy.

The host may depend on `@ai-crew-suite/plugin-platform-backend` and Backstage
framework modules only. Temporal workers, execution-worker code, storage broker
entrypoints, and capability broker entrypoints remain outside this process; the
platform backend communicates with the external Temporal and Token Broker
services through their defined client contracts.

Guest sign-in is added only when `AI_CREW_SUITE_ENABLE_GUEST_AUTH=true` is set
for an explicitly local development session. The platform backend's startup
validation remains enabled. Set `AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN`,
`TOKEN_BROKER_INTERNAL_SERVICE_TOKEN`, and `POSTGRES_PASSWORD` through the
environment; none has a source-controlled fallback. The app config points local
development at PostgreSQL `127.0.0.1:15432`, Temporal `127.0.0.1:7233`, the
Token Broker `127.0.0.1:7010`, and the OTel Collector `127.0.0.1:4318`.
The start script builds and runs the compiled backend; restart it after changes.
The default-deny policy does not yet grant the local guest access to runs.
Trace export is not yet protected by the required redaction processor; do not
send sensitive traces to a collector with this host.
