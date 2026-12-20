# Token Broker Protocol v1 Fixtures

These deterministic files are protocol evidence for P0 compatibility and
boundary testing. They are not runtime construction helpers.

Fixture helpers MUST NOT copy fixture access tokens into `CredentialLease` or
`SecretEnvelope` directly. Raw wire leases MUST pass through the future P1
rehydration boundary. Redaction fixtures MUST remain free of token canaries and
other custody material.
