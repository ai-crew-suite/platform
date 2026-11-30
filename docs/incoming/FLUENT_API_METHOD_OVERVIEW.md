# Core builder primitives

`.addChoice(name, router)`  Unresolved: BD-3
`.addHypothesisFork(name, config)`  Unresolved: SD-15, BD-3
`.addParallelForEach(name, config)`  Unresolved: BD-3
`.addStep(name, handler, options?)`
`.addStreamingStep(name, handler, options?)`  Unresolved: SD-15
`.checkpoint(name)`
`.compile()`
`.repeatUntil(name, config)`
`.requireApproval(name, config)`
`.setTerminalOutcome(name, handler)`
`.waitForSignal(name, config)`

`.addInterceptor(interceptor)`  Unresolved: BD-11 do we need both .extend() and `.addInterceptor()`

The `.addInterceptor()` method registers global cross-cutting middleware blocks onto your agentic workflow. It is designed for platform engineers to embed global intercept hooks that run seamlessly across every single step boundary. It functions identically to traditional server interceptors or HTTP middleware. You can use interceptors to inject corporate-wide security compliance logs, track OpenTelemetry performance spans at the micro-step level, inject systemic metadata properties, or manipulate the real-time Server-Sent Events (SSE) data stream right before it payload-serializes out to the network interface.

`.extend(extensionPlugin)`  Unresolved: BD-11 do we need both .extend() and `.addInterceptor()`

The `.extend()` method is the core extensibility mechanism of the agentic workflow framework. It allows plugin developers to hook into the underlying compilation and execution lifecycle of a workflow to inject custom cross-cutting concerns—such as automated Slack notification alerts on failures, global Datadog metrics tracking, or specialized enterprise caching proxies. Similar to Express middleware.

`.useHelpers(helpers)`

The `.useHelpers()` method binds domain-specific utility functions directly to your agent's execution pipeline context (`ctx.*`).

`.configureCompliance(config)`
`.configureFinOps(config)`
`.configureResilience(config)`
`.configureStorage(config)`
`.configureThrottling(config)`
`.configureVersion(config)`  Unresolved: SD-15


BD-11 Extension and middleware model. Builder `.extend()` / `.addInterceptor()`, Temporal interceptors, mandatory platform interceptors, and the no-custom-tracing rule.

`ctx.auth.getPluginRequestToken(options)`

This method allows your agentic workflow to request an ephemeral, backend-signed token from Backstage's native AuthService Core API that asserts the request originates from your authorized core agent engine workspace, ensuring secure inter-plugin authentication.

`ctx.cache.get(key)`
`ctx.cache.set(key, value, ttlMs?)`

Hooks directly into Backstage's native `CacheService` Core API.

`ctx.catalog.getSystemDependencies(systemRef)`

The `ctx.catalog.getSystemDependencies()` method provides direct, type-safe access to the relationship graph of the Backstage Software Catalog. Instead of developers writing manual entity relationship queries, filtering JSON arrays, or traversing graph strings recursively, `getSystemDependencies` wraps the native Backstage Catalog graph engine. It returns a strongly-typed list of all components, APIs, and resources structurally bound to the parent system, enabling automated impact analysis before high-risk changes are triggered.

`ctx.discovery.getBaseUrl(pluginId)`

Hooks directly into Backstage's native `DiscoveryService` Core API. Instead of requiring developers to pass manual environment variables, hardcode local network paths, or worry about upstream cluster proxies, getBaseUrl asks the native Backstage infrastructure to automatically resolve the exact internal URL for any other registered backend plugin.

`ctx.health.flagLivenessFailure(reason)`

Hooks directly into Backstage's native `RootHealthService` Core API. While Temporal provides timeouts, flagLivenessFailure lets the agent take programmatic control over its environment. If an irrecoverable crash or corruption occurs, the agent can signal the system container directly. This causes Kubernetes liveness probes to fail, automatically restarting the pod container and spinning up a fresh worker node pool to heal the platform.

`ctx.lifecycle.addShutdownHook(hookFn)`

Hooks directly into Backstage's native `LifecycleService` Core Backend API. When a platform team deploys an update or the cloud infrastructure autoscales, active Node.js processes receive a `SIGTERM` shutdown signal to allow graceful recycling. While the underlying Temporal framework guarantees that the overall workflow state will survive a process crash or restart, individual step handlers might be executing volatile, raw node sub-processes at that exact millisecond (such as local file compilations, large data streaming streams, or multi-turn local calculations). `addShutdownHook` allows developers to register emergency cleanup callbacks that fire instantly right before the hosting node process terminates, providing an active shield for running assets.

`ctx.notifications.send(targetRef, content)`

Hooks directly into Backstage's native `NotificationService` Core Backend API. The portal automatically routes the alert—dropping it into a user's real-time in-app bell notification tray, dispatching an urgent email, or piping a styled payload card straight to a team's Microsoft Teams or Slack channel depending on their personal workspace preferences.

`ctx.notifications.requestAction(targetRef, responseSchema)`

Handles interactive human tasks within the Backstage notification ecosystem. While `ctx.notifications.send` is a fire-and-forget notification tool for status updates, requestAction creates a two-way communication pipe. It puts the workflow to sleep natively in the cloud and drops an actionable task card directly into a user's or group's Backstage inbox feed.

`ctx.permissions.authorize(options)`

Hooks directly into Backstage's native `PermissionsService` Core Backend API.

`ctx.plugin.getId()`

Hooks directly into Backstage's native `PluginMetadataService` Core Backend API. Instead of developers hardcoding strings or manually specifying which component workspace is executing the active code, getId acts as a runtime reflection utility. It returns the immutable, unique string identifier of the specific Backstage backend plugin that initiated the running workflow instance. This enables automated compliance auditing, isolated metrics tracking, and scoped configuration routing without polluting your domain models.

`ctx.scheduler.scheduleTask(config)`

Hooks directly into Backstage's native Distributed Task Scheduler Core Service. Instead of writing custom in-memory timers (setInterval), cron managers, or custom polling queues (which break across multiple horizontally scaled backend servers and introduce severe race conditions), scheduleTask coordinates through your central Backstage relational database. It guarantees that a recurring agent workflow triggers exactly once across your entire distributed cloud fleet, safely handling leader election, persistence, and cluster coordinating behind the scenes.

`ctx.search.query(text, options)`

Hooks directly into Backstage's native `SearchService` Core Backend API. Lets your agent query the centralized, pre-indexed Backstage catalog and document stores in a single, unified call. The method searches across indexed markdown repositories, TechDocs architecture manuals, software catalog schemas, and external API indexes configured by your organization out-of-the-box.

`ctx.urlReader.readUrl(url)`

Hooks directly into Backstage's native `UrlReaderServic` Core Backend API. In an internal developer platform (IDP), agents frequently need to extract raw code snippets, software specifications (`app-config.yaml`), dependency files (`package.json`), or documentation markdown files from multiple source locations spread throughout the company's network. The agent passes an internal repository file path target URL, and the native Backstage infrastructure handles resolving credentials, navigating firewalls, and pulling raw text buffers natively whether the resource is hosted on GitHub, GitLab, Bitbucket, Azure DevOps, or an internal AWS S3 bucket.

`ctx.userInfo.getUserInfo(token)`

Hooks directly into Backstage's native UserInfoService Core Backend API. Instead of developers writing manual token-decoding logic, verifying JSON Web Key Sets (JWKS), or parsing raw payload strings, getUserInfo securely converts a valid session token into a clean, human-readable user profile interface. This enables your agent to personalize its communications, check group memberships, or resolve exact user refs dynamically within the running step logic.