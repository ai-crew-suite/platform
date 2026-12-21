# Token Broker Boundary Fixtures

The positive fixtures demonstrate the only approved package edges, including
composition-root-only AWS, GCP, and Azure KMS adapter ownership. Every
source fixture under `forbidden-imports/` and `forbidden-deep-paths/` is an
intentional negative gate and MUST produce both a named ESLint diagnostic and a
named dependency-cruiser diagnostic. Manifest fixtures MUST be rejected by the
manifest checker.

An exact source fixture listed in `expected-failures.json` is never an expected
success. Negative fixtures MUST NOT be skipped, xfailed, ignored by a broad
pattern, or converted to a passing case. Timeouts and killed tool processes are
test failures.
