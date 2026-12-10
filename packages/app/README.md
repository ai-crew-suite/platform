# Backstage frontend host

`@ai-crew-suite/app` is the Zone D React/Backstage application shell. It owns
the application frame, routes, and navigation, and mounts the frontend exports
from `@ai-crew-suite/plugin-platform` under `/ai-crew-suite`.

The shell displays the Run Inspector and Control Surfaces but does not own
backend state, workers, broker credentials, or persistence. The current pages
show placeholder data and are not yet connected to live backend APIs.

Run the app alongside the backend with `yarn dev:app`; start the backend with
`yarn dev:backend`. The app start command builds its TypeScript project
references before launching the development server.
