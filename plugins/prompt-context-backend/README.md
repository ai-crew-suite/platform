# `@ai-crew-suite/plugin-prompt-context-backend`

Backstage New Backend System plugin for authenticated prompt-context assembly.
It owns Catalog and TechDocs loading, redaction, range and budget enforcement,
run ownership checks, and durable source provenance.

`@ai-crew-suite/plugin-prompt-context-common` is the only prompt-context package
that may be consumed by browsers. Runtime Backstage access, PostgreSQL access,
HTTP loading, and service credentials remain behind this backend boundary.

Set `aiCrewSuite.promptContext.enabledSources` to an optional subset of
`catalog` and `techdocs`; when omitted, all registered source handlers are
enabled.
