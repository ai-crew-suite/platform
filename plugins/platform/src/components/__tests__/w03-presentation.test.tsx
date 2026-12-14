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
// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FollowUpSuggestions } from '../FollowUpSuggestions.js';
import type { RunSnapshot } from '../../api/platform-client.js';
import { RunInspector } from '../RunInspector.js';
import { TraceLink } from '../TraceLink.js';
import { VoiceResponse } from '../VoiceResponse.js';

afterEach(() => cleanup());

function findButton(node: React.ReactNode): React.ReactElement | undefined {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement(child)) continue;
    if (child.type === 'button') return child;
    const nested = findButton(
      (child.props as { children?: React.ReactNode }).children,
    );
    if (nested) return nested;
  }
  return undefined;
}

describe('W03 presentation contracts', () => {
  it('[REQ-023] presents trace-ID fallback without conflating Temporal workflow identity', () => {
    const onCopyTraceId = vi.fn();
    const trace = renderToStaticMarkup(
      <TraceLink
        traceId="trace-123"
        temporalUiHref="https://temporal.example/workflows/workflow-123"
        workflowId="workflow-123"
        onCopyTraceId={onCopyTraceId}
      />,
    );
    expect(trace).toContain('Trace ID: trace-123');
    expect(trace).toContain('Open Temporal workflow (workflow-123)');
    expect(trace).not.toContain('trace-123</a>');
    const traceElement = TraceLink({
      traceId: 'trace-123',
      onCopyTraceId,
    });
    const copyButton = traceElement && findButton(traceElement);
    if (copyButton) {
      (copyButton.props as { onClick: () => void }).onClick();
    }
    expect(onCopyTraceId).toHaveBeenCalledWith('trace-123');

    expect(renderToStaticMarkup(
      <TraceLink
        traceId="trace-123"
        traceViewerHref="javascript:alert(1)"
        onCopyTraceId={onCopyTraceId}
      />,
    )).not.toContain('javascript:');
    expect(renderToStaticMarkup(
      <TraceLink onCopyTraceId={onCopyTraceId} temporalUiHref="https://temporal.example" />,
    )).toBe('');
    const snapshot = {
      status: 'running',
      events: [],
      run: {},
    } as unknown as RunSnapshot;
    expect(renderToStaticMarkup(
      <RunInspector
        state="ready"
        snapshot={snapshot}
        traceId="trace-123"
        onCopyTraceId={onCopyTraceId}
      />,
    )).toContain('Trace ID: trace-123');
  });

  it('[REQ-328] renders typed prompt-only suggestions and omits disabled or exhausted tasks', () => {
    const props = {
      suggestions: [{ id: 's-1', label: 'Explain the result', prompt: 'Explain result 42.' }],
      enabled: true,
      budgetAvailable: true,
      locale: 'es-MX',
      onSubmitTurn: vi.fn(),
    };
    const markup = renderToStaticMarkup(<FollowUpSuggestions {...props} />);
    expect(markup).toContain('aria-label="Sugerencias de seguimiento"');
    expect(markup).toContain('Explain the result');
    expect(markup).not.toContain('token');
    const suggestionTree = FollowUpSuggestions(props);
    const suggestionButton = suggestionTree && findButton(suggestionTree);
    if (suggestionButton) {
      (suggestionButton.props as { onClick: () => void }).onClick();
    }
    expect(props.onSubmitTurn).toHaveBeenCalledWith('Explain result 42.');
    expect(renderToStaticMarkup(
      <FollowUpSuggestions {...props} budgetAvailable={false} />,
    )).toBe('');
    expect(renderToStaticMarkup(
      <FollowUpSuggestions {...props} enabled={false} />,
    )).toBe('');
    expect(renderToStaticMarkup(
      <FollowUpSuggestions {...props} unavailable />,
    )).toContain('no están disponibles temporalmente');
  });

  it('[REQ-326] keeps concise spoken output beside visual output and exposes local stop', () => {
    const stopLocalSpeech = vi.fn();
    const response = VoiceResponse({
      spokenSummary: 'Build passed with one warning.',
      speaking: true,
      stopLocalSpeech,
      children: <div>Full structured response</div>,
    });
    const button = findButton(response);
    expect(button && React.isValidElement(button)).toBe(true);
    if (React.isValidElement(button)) {
      (button.props as { onClick: () => void }).onClick();
    }
    expect(stopLocalSpeech).toHaveBeenCalledOnce();
    const markup = renderToStaticMarkup(
      <VoiceResponse
        spokenSummary="Build passed with one warning."
        speaking={true}
        stopLocalSpeech={stopLocalSpeech}
      >
        <div>Full structured response</div>
      </VoiceResponse>,
    );
    expect(markup).toContain('aria-label="Spoken summary"');
    expect(markup).toContain('Full structured response');
    expect(markup).toContain('Stop speaking');
  });

  it('has no WCAG 2.2 AA axe violations for server-shaped suggestions', async () => {
    const { container } = render(
      <FollowUpSuggestions
        suggestions={[{
          id: 'suggestion-1',
          prompt: 'Summarize the deployment result.',
          kind: 'summary',
        }]}
        enabled
        budgetAvailable
        status="available"
        locale="ar"
        onSubmitTurn={vi.fn()}
      />,
    );

    const results = await axe.run(container, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag22aa'],
      },
    });
    expect(results.violations).toEqual([]);
  });
});
