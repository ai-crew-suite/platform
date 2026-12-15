# Adding Backstage Prompt Context to Workflows

Use `promptContext` on a workflow step to declare read-only Backstage evidence
that the execution worker assembles before the step runs.

```ts
import { createWorkflow } from '@ai-crew-suite/workflow-core';

interface PaymentReviewInput {
  readonly entityRef: string;
  readonly incidentId: string;
}

interface PaymentReviewState {
  readonly input: PaymentReviewInput;
  readonly summary?: string;
}

export const paymentReviewWorkflow = createWorkflow<
  PaymentReviewState,
  PaymentReviewState
>({
  definitionId: 'payment-service-review',
  inputSchema: {
    type: 'object',
    properties: {
      input: {
        type: 'object',
        properties: {
          entityRef: { type: 'string' },
          incidentId: { type: 'string' },
        },
        required: ['entityRef', 'incidentId'],
      },
    },
    required: ['input'],
  },
  stateSchema: {
    type: 'object',
    properties: {
      input: { type: 'object' },
      summary: { type: 'string' },
    },
    required: ['input'],
  },
})
  .addStep('review', {
    kind: 'reasoning',
    reasoning: {
      systemPrompt: 'Review operational evidence and produce a concise summary.',
      taskPrompt: 'Summarize service ownership and current operational state.',
    },
    promptContext: {
      sources: [
        {
          kind: 'catalog',
          sourceId: '{{input.entityRef}}',
          required: true,
          maxChars: 8_000,
        },
        {
          kind: 'techdocs',
          sourceId: 'component:default/payments-api',
          sourceRevision: 'latest',
          expectedAttachmentCount: 3,
        },
        {
          kind: 'kubernetes',
          sourceId: 'component:default/payments-api',
          ranges: [{ start: 0, end: 4_000 }],
        },
      ],
      totalBudgetChars: 20_000,
      requireCompleteEvidence: true,
    },
  })
  .compile();
```

## Source resolution

`{{input.entityRef}}` is resolved against the frozen arguments supplied to the
step. A placeholder must resolve to a non-empty string. Missing required paths,
objects, arrays, malformed paths, and credential-bearing values fail closed.
Unresolved optional sources are omitted.

The worker merges run- or turn-attached `contextSources` with the step's
declared sources and deduplicates them by `(kind, sourceId, sourceRevision)`.
This supports later user `@mentions` without changing the authoring
declaration.

## Defaults and bounds

| Field | Default |
| --- | ---: |
| `sourceRevision` | `'latest'` |
| `required` | `false` |
| `maxChars` | `16_000` |
| `totalBudgetChars` | `32_000` |
| `requireCompleteEvidence` | `false` |

Each `maxChars` value must be positive and no greater than
`totalBudgetChars`. `sources` must contain at least one entry. Assembled
records are rendered as lower-trust volatile prompt data with provenance
headers; they are not placed in the stable prompt-cache prefix.
