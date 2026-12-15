# `@ai-crew-suite/plugin-prompt-context-common`

Isomorphic contracts and permission definitions shared by the prompt-context
frontend, Backstage backend plugin, and execution worker.

This package must remain safe in browsers and Node.js. It must not import Node.js
builtins or `@backstage/backend-*` packages. Runtime source loading and
authorization belong in `@ai-crew-suite/plugin-prompt-context-backend`.
