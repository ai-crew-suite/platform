/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import React from 'react';
import type { DefinitionManifest } from '@ai-crew-suite/workflow-core';

/** Props for the launch form. */
export interface SchemaLaunchFormProps {
  readonly manifest: DefinitionManifest;
  readonly onSubmit: (input: Readonly<Record<string, unknown>>) => void;
}

/** Schema-driven launch form with associated field labels. */
export function SchemaLaunchForm({
  manifest,
  onSubmit,
}: SchemaLaunchFormProps): JSX.Element {
  const properties = manifest.inputJsonSchema.properties ?? {};
  const [value, setValue] = React.useState<Record<string, unknown>>({});
  return (
    <form
      aria-label="Launch workflow"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      {Object.entries(properties).map(([name, property]) => (
        <label key={name}>
          {name}
          <input
            name={name}
            type={property.type === 'boolean' ? 'checkbox' : property.type === 'number' ? 'number' : 'text'}
            required={manifest.inputJsonSchema.required?.includes(name)}
            onChange={event => setValue(current => ({
              ...current,
              [name]: property.type === 'boolean' ? event.target.checked : event.target.value,
            }))}
          />
        </label>
      ))}
      <button type="submit">Launch</button>
    </form>
  );
}

/** A human decision card shared by approval and clarification surfaces. */
export interface InteractionCardProps {
  readonly kind: 'approval' | 'clarification' | 'reauth';
  readonly title: string;
  readonly onResolve: () => void;
  readonly resolved?: boolean;
}

/** Renders an accessible action card for a pending interaction. */
export function InteractionCard({
  kind,
  title,
  onResolve,
  resolved = false,
}: InteractionCardProps): JSX.Element {
  return (
    <section aria-label={`${kind} action`} aria-live="polite">
      <h2>{title}</h2>
      <button type="button" onClick={onResolve} disabled={resolved}>
        {resolved ? 'Resolved' : kind === 'reauth' ? 'Re-authorize' : 'Resolve'}
      </button>
    </section>
  );
}

/** Props for the paginated runs list. */
export interface RunsListProps {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly nextCursor?: string;
  readonly onNext?: () => void;
}

/** Accessible scope-bound runs list with keyset continuation. */
export function RunsList({ items, nextCursor, onNext }: RunsListProps): JSX.Element {
  return (
    <section aria-label="Runs">
      <table>
        <caption>Runs</caption>
        <thead><tr><th scope="col">Run</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {items.map(item => (
            <tr key={String(item['runId'])}>
              <td>{String(item['runId'])}</td>
              <td>{String(item['status'] ?? 'UNKNOWN')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && <button type="button" onClick={onNext}>Next page</button>}
    </section>
  );
}

/** Props for the usage summary. */
export interface UsageSummaryProps {
  readonly summary?: unknown;
}

/** Displays FinOps usage while preserving unknown measurements. */
export function UsageSummary({ summary }: UsageSummaryProps): JSX.Element {
  const record = (summary ?? {}) as Record<string, unknown>;
  return (
    <section aria-label="FinOps usage">
      <h2>Usage</h2>
      <span>{String(record['status'] ?? 'UNKNOWN')}</span>
    </section>
  );
}

/** Props for an operator fleet health panel. */
export interface FleetHealthProps {
  readonly health?: unknown;
}

/** Displays fleet health without claiming unknown sources are healthy. */
export function FleetHealth({ health }: FleetHealthProps): JSX.Element {
  const record = (health ?? {}) as Record<string, unknown>;
  return (
    <section aria-label="Operator fleet health">
      <h2>Fleet health</h2>
      <span>{String(record['status'] ?? 'unknown')}</span>
    </section>
  );
}
