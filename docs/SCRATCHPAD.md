# Release and rollout governance

| ID    | Decision | Affects | Blocking? |
| :---- | :----------------------------------------------------------- | :--------- | :----------------------------- |
| SD-21 | **Release and rollout governance.** Staged agent rollouts and rollback, the four-stage model migration protocol, consecutive-failure auto-rollback. | 02, 06, 07 | No |

## 3.6.UR-05 Staged agent release rollouts and operator feedback API (SD-21).

> This combines two capabilities:
>
> - **Staged rollouts:** Release a tested agent revision to a small group first, monitor results, and roll back to a known-good revision if needed.
> - **Operator feedback API:** Let users or operators record feedback tied to a specific run and agent revision.
>
> **Unresolved:** SD-21 covers rollout and rollback governance, but its decision text doesn't explicitly mention the feedback API. That part of the bullet needs scope clarification. See [the proposal](docs/discovery/06-backstage-control-plane.md#L230).

## 3.7.UR-04 Four-stage model rollout protocol (SD-21).

> This asks whether launch should require a governed process for upgrading a model rather than simply changing its configuration:
>
> 1. Benchmark the candidate against the current model using golden datasets.
> 2. Review prompts for workarounds that the new model no longer needs.
> 3. Shadow test sampled real requests with tool writes disabled or simulated.
> 4. Canary rollout gradually, with monitoring and a rollback path.
>
> The percentages in the [proposal](docs/discovery/07-nfrs-security-observability.md#L464) are examples, not confirmed launch requirements. SD-21 leaves the protocol and rollout governance unresolved.

## General capabilities from P0–P17 (not decided by SD-06)

These are the 18 capabilities identified in the Kaza goal reconciliation controller analysis


| Item | Lesson | Where it is scoped |
| :-- | :-- | :-- |
| P12 | Immutable revision identity; offline regression replay; online evals; staged rollout and rollback. | Proposed Launch: 01, 07. Unresolved: SD-20, SD-21. |
