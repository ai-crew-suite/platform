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
import type {
  PromptContextSourceSpec,
} from '@ai-crew-suite/workflow-core';
import type { PlatformClient } from '../api/platform-client.js';

const MENTION_PATTERN =
  /@(catalog|techdocs|kubernetes):([A-Za-z0-9][A-Za-z0-9._:/-]*)/g;

/** A resolved Backstage source displayed in the prompt-context attachment bar. */
export interface PromptContextAttachment {
  readonly kind: PromptContextSourceSpec['kind'];
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly required: boolean;
  readonly maxChars: number;
  readonly title: string;
  readonly reference: string;
}

/** Props for the interactive prompt-context attachment bar. */
export interface PromptContextAttachmentBarProps {
  readonly client: Pick<PlatformClient, 'resolveMention'>;
  readonly attachments: readonly PromptContextAttachment[];
  readonly onAttachmentsChange: (
    attachments: readonly PromptContextAttachment[],
  ) => void;
  readonly text?: string;
  readonly label?: string;
}

/** Parses supported Backstage mention tokens into resolver references. */
export function parsePromptContextMentions(
  text: string,
): readonly {
  readonly kind: PromptContextSourceSpec['kind'];
  readonly entityRef: string;
  readonly reference: string;
}[] {
  const mentions: {
    readonly kind: PromptContextSourceSpec['kind'];
    readonly entityRef: string;
    readonly reference: string;
  }[] = [];
  const pattern = new RegExp(MENTION_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    mentions.push({
      kind: match[1] as PromptContextSourceSpec['kind'],
      entityRef: match[2]!,
      reference: `${match[1]}:${match[2]}`,
    });
  }
  return mentions;
}

/** Produces the portable, display-field-free request contract. */
export function promptContextSpecs(
  attachments: readonly PromptContextAttachment[],
): readonly PromptContextSourceSpec[] {
  return attachments.map(attachment => ({
    kind: attachment.kind,
    sourceId: attachment.sourceId,
    sourceRevision: attachment.sourceRevision,
    required: attachment.required,
    maxChars: attachment.maxChars,
  }));
}

/** Resolves mentions and presents removable prompt-context source chips. */
export function PromptContextAttachmentBar({
  client,
  attachments,
  onAttachmentsChange,
  text = '',
  label = 'Prompt context',
}: PromptContextAttachmentBarProps): JSX.Element {
  const [reference, setReference] = React.useState('');
  const [resolving, setResolving] = React.useState(false);
  const [notice, setNotice] = React.useState<string>();
  const attachmentsRef = React.useRef(attachments);
  const attempted = React.useRef(new Set<string>());
  attachmentsRef.current = attachments;

  const resolveReference = React.useCallback(async (
    input: string,
  ): Promise<void> => {
    const mention = parsePromptContextMentions(`@${input}`)[0];
    if (!mention) {
      setNotice('Enter @catalog:, @techdocs:, or @kubernetes: followed by an entity reference.');
      return;
    }
    if (attempted.current.has(mention.reference)) return;
    attempted.current.add(mention.reference);
    setResolving(true);
    setNotice(undefined);
    try {
      const resolved = await client.resolveMention(mention.reference);
      if (resolved === undefined || resolved.kind !== mention.kind) {
        setNotice('Context is unavailable or not permitted.');
        return;
      }
      const sourceId = 'id' in resolved ? resolved.id : mention.entityRef;
      const key = `${mention.kind}:${sourceId}`;
      if (attachmentsRef.current.some(
        attachment =>
          `${attachment.kind}:${attachment.sourceId}` === key,
      )) {
        return;
      }
      onAttachmentsChange([
        ...attachmentsRef.current,
        {
          kind: mention.kind,
          sourceId,
          sourceRevision: 'latest',
          required: false,
          maxChars: 16_000,
          title: 'title' in resolved ? resolved.title : sourceId,
          reference: mention.reference,
        },
      ]);
      setReference('');
    } catch {
      setNotice('Context is unavailable or not permitted.');
    } finally {
      setResolving(false);
    }
  }, [client, onAttachmentsChange]);

  React.useEffect(() => {
    for (const mention of parsePromptContextMentions(text)) {
      void resolveReference(mention.reference);
    }
  }, [resolveReference, text]);

  return (
    <section aria-label={label}>
      <div aria-label="Attached prompt context">
        {attachments.map(attachment => {
          const key = `${attachment.kind}:${attachment.sourceId}`;
          return (
            <div key={key}>
              <strong>{attachment.kind}</strong>
              {' '}
              <span>{attachment.title}</span>
              {attachment.title !== attachment.sourceId && (
                <>
                  {' '}
                  <span>{attachment.sourceId}</span>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={attachment.required}
                  aria-label={`Require ${attachment.title}`}
                  onChange={event => {
                    onAttachmentsChange(attachments.map(item =>
                      item === attachment
                        ? { ...item, required: event.target.checked }
                        : item,
                    ));
                  }}
                />
                Required
              </label>
              <button
                type="button"
                aria-label={`Remove ${attachment.title}`}
                onClick={() => {
                  onAttachmentsChange(attachments.filter(item => item !== attachment));
                }}
              >
                Remove
              </button>
            </div>
          );
        })}
      </div>
      <label>
        Add context
        <input
          aria-label="Add context mention"
          placeholder="@catalog:component/default/payments-api"
          value={reference}
          onChange={event => setReference(event.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={resolving || !reference.trim()}
        onClick={() => {
          const input = reference.trim().replace(/^@/, '');
          attempted.current.delete(input);
          void resolveReference(input);
        }}
      >
        {resolving ? 'Resolving context' : 'Add context'}
      </button>
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
