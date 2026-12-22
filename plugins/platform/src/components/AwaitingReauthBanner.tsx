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
import { Button, Paper, Typography } from '@material-ui/core';
import {
  isSafeAuthorizationUrl,
  PlatformApiError,
  type ConnectionBrokerStatus,
  type PlatformClient,
  type ReauthContext,
  type ReauthResumeInput,
} from '../api/platform-client.js';
import { getPlatformMessages } from '../i18n/platform-messages.js';

type BannerOperation = 'authorize' | 'resume';

interface CompletedConsent {
  readonly connectionId?: string;
  readonly consentId?: string;
}

/** Props for an authoritative suspended reauthorization banner. */
export interface AwaitingReauthBannerProps {
  readonly runId: string;
  readonly context: ReauthContext;
  readonly client: Pick<
    PlatformClient,
    'startOAuthConsent' | 'resumeRunAfterReauth'
  >;
  readonly navigate?: (authorizationUrl: string) => void;
  readonly locale?: string;
  readonly postConnectRedirectUri?: string;
  /** Authoritative broker projection obtained from the server status response. */
  readonly brokerStatus?: ConnectionBrokerStatus;
}

function defaultNavigate(authorizationUrl: string): void {
  window.location.assign(authorizationUrl);
}

function boundedQueryValue(value: string | null): string | undefined {
  if (!value || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
    return undefined;
  }
  return value;
}

function reauthConsentKey(runId: string): string {
  return `ai-crew-suite:reauth-consent:${runId}`;
}

function completedConsentFromLocation(
  runId: string,
  context: ReauthContext,
): CompletedConsent | undefined {
  if (typeof window === 'undefined') return undefined;
  const params = new URLSearchParams(window.location.search);
  if (params.get('oauthError')) return undefined;
  const explicitCompletion = params.get('oauthComplete') === '1';
  const consentId = boundedQueryValue(params.get('consentId'));
  let storedConsentId: string | undefined;
  try {
    storedConsentId = boundedQueryValue(
      window.sessionStorage.getItem(reauthConsentKey(runId)),
    );
  } catch {
    storedConsentId = undefined;
  }
  const finalConnectionId = context.connectionId;
  const finalConsentId = consentId ?? storedConsentId;
  if (!explicitCompletion || !finalConsentId) {
    return undefined;
  }
  return {
    ...(finalConnectionId ? { connectionId: finalConnectionId } : {}),
    ...(finalConsentId ? { consentId: finalConsentId } : {}),
  };
}

function resumeInput(
  completed: CompletedConsent,
): ReauthResumeInput | undefined {
  if (completed.connectionId && completed.consentId) {
    return {
      connectionId: completed.connectionId,
      consentId: completed.consentId,
    };
  }
  return undefined;
}

function safeRunReturn(runId: string): string {
  return `/ai-crew-suite/runs?run=${encodeURIComponent(runId)}&oauthComplete=1`;
}

/** Renders OAuth reauthorization and post-consent run resume actions. */
export function AwaitingReauthBanner({
  runId,
  context,
  client,
  navigate = defaultNavigate,
  locale,
  postConnectRedirectUri,
  brokerStatus,
}: AwaitingReauthBannerProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  const [operation, setOperation] =
    React.useState<BannerOperation>('authorize');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');
  const [retryable, setRetryable] = React.useState(false);
  const [blockedOperation, setBlockedOperation] =
    React.useState<BannerOperation>();
  const actionRef = React.useRef<HTMLButtonElement>(null);
  const statusRef = React.useRef<HTMLDivElement>(null);
  const resumedRef = React.useRef(false);
  const operationInFlightRef = React.useRef(false);
  const external = brokerStatus?.mode === 'external-broker';
  const consentAvailable =
    brokerStatus?.capabilities.consent !== 'unsupported' &&
    blockedOperation !== 'authorize';
  const bindingAvailable =
    brokerStatus?.capabilities.binding !== 'unsupported' &&
    blockedOperation !== 'resume';
  const canAuthorize = consentAvailable && (!external || bindingAvailable);

  React.useEffect(() => {
    if (message || error) statusRef.current?.focus();
  }, [error, message]);

  const resume = React.useCallback(async (
    completed: CompletedConsent,
  ): Promise<void> => {
    const input = resumeInput(completed);
    if (
      !input ||
      resumedRef.current ||
      operationInFlightRef.current
    ) return;
    resumedRef.current = true;
    operationInFlightRef.current = true;
    setOperation('resume');
    setBusy(true);
    setError('');
    setRetryable(false);
    setMessage(messages.reauthResuming);
    try {
      const response = await client.resumeRunAfterReauth(runId, input);
      if (response.status === 'verification_pending') {
        setMessage(external
          ? messages.externalVerificationPending
          : messages.reauthVerificationPending);
        setRetryable(true);
      } else {
        try {
          window.sessionStorage.removeItem(reauthConsentKey(runId));
        } catch {
          // The resume itself is complete even when local cleanup is unavailable.
        }
        setMessage(messages.reauthResumed);
      }
    } catch (caught) {
      resumedRef.current = false;
      setMessage('');
      if (
        caught instanceof PlatformApiError &&
        caught.code === 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE'
      ) {
        setBlockedOperation('resume');
        setRetryable(false);
        setError(messages.externalVerificationUnavailable);
      } else if (
        external &&
        caught instanceof PlatformApiError &&
        caught.code === 'ACCESS_REVOKED'
      ) {
        setRetryable(false);
        setError(messages.externalAccessRevoked);
      } else if (
        external &&
        caught instanceof PlatformApiError &&
        caught.code === 'FORBIDDEN'
      ) {
        setRetryable(false);
        setError(messages.externalAccountMismatch);
      } else {
        setRetryable(
          caught instanceof PlatformApiError ? caught.retryable : true,
        );
        setError(
          caught instanceof PlatformApiError
            ? caught.message
            : messages.reauthResumeFailed,
        );
      }
    } finally {
      operationInFlightRef.current = false;
      setBusy(false);
    }
  }, [client, external, messages, runId]);

  React.useEffect(() => {
    if (external && !bindingAvailable) return;
    const completed = completedConsentFromLocation(runId, context);
    if (completed) void resume(completed);
  }, [bindingAvailable, context, external, resume, runId]);

  const authorize = async (): Promise<void> => {
    if (operationInFlightRef.current) return;
    operationInFlightRef.current = true;
    setOperation('authorize');
    setBusy(true);
    setError('');
    setRetryable(false);
    setMessage(messages.reauthStarting);
    try {
      const response = await client.startOAuthConsent({
        providerInstanceId: context.providerInstanceId,
        postConnectRedirectUri:
          postConnectRedirectUri ?? safeRunReturn(runId),
      });
      if ('status' in response) {
        setBlockedOperation('authorize');
        setError(messages.externalConsentUnavailable);
        setMessage('');
        return;
      }
      if (!isSafeAuthorizationUrl(response.authorizationUrl)) {
        setError(messages.reauthStartFailed);
        setMessage('');
        setRetryable(true);
        return;
      }
      try {
        window.sessionStorage.setItem(
          reauthConsentKey(runId),
          response.consentId,
        );
      } catch {
        // A validated callback query can still resume when local storage is blocked.
      }
      setMessage(messages.redirectingForConsent);
      navigate(response.authorizationUrl);
    } catch (caught) {
      setMessage('');
      if (
        caught instanceof PlatformApiError &&
        caught.code === 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE'
      ) {
        setBlockedOperation('authorize');
        setRetryable(false);
        setError(messages.externalConsentUnavailable);
      } else {
        setRetryable(
          caught instanceof PlatformApiError ? caught.retryable : true,
        );
        setError(
          caught instanceof PlatformApiError
            ? caught.message
            : messages.reauthStartFailed,
        );
      }
    } finally {
      operationInFlightRef.current = false;
      setBusy(false);
      if (!message) actionRef.current?.focus();
    }
  };

  const retry = (): void => {
    if (operation === 'resume') {
      const completed = completedConsentFromLocation(runId, context);
      if (completed) void resume(completed);
      return;
    }
    void authorize();
  };

  const providerName =
    context.providerDisplayName ?? context.providerInstanceId;
  const externalProviderName =
    brokerStatus?.providerLabel ?? brokerStatus?.externalProvider;

  return (
    <Paper
      component="section"
      aria-labelledby="awaiting-reauth-heading"
      role="region"
    >
      <Typography
        component="h2"
        variant="h5"
        id="awaiting-reauth-heading"
      >
        {messages.awaitingReauth}
      </Typography>
      {external && (
        <Typography component="p">
          <strong>{messages.externalCredentialProvider}</strong>
          {externalProviderName && (
            <>
              {': '}<bdi>{externalProviderName}</bdi>
            </>
          )}
        </Typography>
      )}
      <Typography>{messages.reauthRequired(providerName)}</Typography>
      {external &&
        brokerStatus?.capabilities.consent === 'unsupported' && (
        <Typography>{messages.externalConsentUnavailable}</Typography>
      )}
      {external &&
        brokerStatus?.capabilities.binding === 'unsupported' && (
        <Typography>{messages.externalVerificationUnavailable}</Typography>
      )}
      <div
        ref={statusRef}
        tabIndex={-1}
        aria-live="polite"
        role={error ? 'alert' : 'status'}
      >
        {error || message}
      </div>
      {canAuthorize && (
        <Button
          ref={actionRef}
          color="primary"
          disabled={busy}
          onClick={() => void authorize()}
        >
          {busy && operation === 'authorize'
            ? messages.reauthorizing
            : messages.reauthorize}
        </Button>
      )}
      {error && retryable && (
        <Button disabled={busy} onClick={retry}>
          {messages.retry}
        </Button>
      )}
      {!error &&
        (
          message === messages.reauthVerificationPending ||
          message === messages.externalVerificationPending
        ) &&
        retryable && (
        <Button
          disabled={busy}
          onClick={() => {
            resumedRef.current = false;
            retry();
          }}
        >
          {messages.retry}
        </Button>
      )}
    </Paper>
  );
}
