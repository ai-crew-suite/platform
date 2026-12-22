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
import { Content, Header, InfoCard, Page } from '@backstage/core-components';
import { useApi } from '@backstage/frontend-plugin-api';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Grid,
  Typography,
} from '@material-ui/core';
import {
  isSafeAuthorizationUrl,
  PlatformApiError,
  type ConnectionBrokerStatus,
  type ConnectionProviderOption,
  type ConnectionSummary,
  type PlatformClient,
} from '../api/platform-client.js';
import { platformApiRef } from '../api/platform-api.js';
import { getPlatformMessages } from '../i18n/platform-messages.js';

type ConnectionAction =
  | {
      readonly kind: 'connect';
      readonly providerInstanceId: string;
      readonly displayName: string;
    }
  | {
      readonly kind: 'disconnect';
      readonly connectionId: string;
      readonly displayName: string;
    };

type PageErrorKind =
  | 'rate_limited'
  | 'unsupported'
  | 'upstream'
  | 'network'
  | 'unexpected';

interface PageError {
  readonly kind: PageErrorKind;
  readonly message: string;
  readonly retryable: boolean;
}

/** Props for connected-account management and its testable navigation boundary. */
export interface ConnectionsPageProps {
  readonly client: Pick<
    PlatformClient,
    'listConnections' | 'startOAuthConsent' | 'revokeConnection'
  >;
  readonly navigate?: (authorizationUrl: string) => void;
  readonly locale?: string;
}

function defaultNavigate(authorizationUrl: string): void {
  window.location.assign(authorizationUrl);
}

function classifyError(caught: unknown, fallback: string): PageError {
  if (!(caught instanceof PlatformApiError)) {
    return { kind: 'network', message: fallback, retryable: true };
  }
  if (caught.status === 429) {
    return { kind: 'rate_limited', message: caught.message, retryable: true };
  }
  if (
    caught.code === 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE' ||
    caught.code === 'UNSUPPORTED'
  ) {
    return { kind: 'unsupported', message: caught.message, retryable: false };
  }
  if (caught.status >= 500 || caught.status === 502 || caught.status === 503) {
    return { kind: 'upstream', message: caught.message, retryable: true };
  }
  return {
    kind: 'unexpected',
    message: caught.message,
    retryable: caught.retryable,
  };
}

function formatLastUsed(value: string, locale?: string): string {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(parsed);
}

function providerActionLabel(
  provider: ConnectionProviderOption,
  connectProvider: string,
  externalManaged: string,
  unsupported: string,
): string {
  if (provider.consentMode === 'external_managed') return externalManaged;
  if (provider.consentMode === 'unsupported') return unsupported;
  return connectProvider;
}

/** Renders self-service connected accounts with auditable action state. */
export function ConnectionsPage({
  client,
  navigate = defaultNavigate,
  locale,
}: ConnectionsPageProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  const [loading, setLoading] = React.useState(true);
  const [connections, setConnections] = React.useState<
    readonly ConnectionSummary[]
  >([]);
  const [providers, setProviders] = React.useState<
    readonly ConnectionProviderOption[]
  >([]);
  const [brokerStatus, setBrokerStatus] =
    React.useState<ConnectionBrokerStatus>();
  const [pageError, setPageError] = React.useState<PageError>();
  const [operationMessage, setOperationMessage] = React.useState('');
  const [busyActions, setBusyActions] = React.useState<
    Readonly<Record<string, boolean>>
  >({});
  const [actionError, setActionError] = React.useState<PageError>();
  const [lastAction, setLastAction] = React.useState<ConnectionAction>();
  const [confirmation, setConfirmation] = React.useState<{
    readonly action: ConnectionAction;
  }>();
  const outcomeRef = React.useRef<HTMLDivElement>(null);
  const actionButtons = React.useRef(
    new Map<string, HTMLButtonElement>(),
  );
  const actionsInFlight = React.useRef(new Set<string>());

  const load = React.useCallback(async () => {
    setLoading(true);
    setPageError(undefined);
    try {
      const response = await client.listConnections();
      setConnections(response.connections);
      setProviders(response.providers ?? []);
      setBrokerStatus(response.brokerStatus);
    } catch (caught) {
      setPageError(classifyError(caught, messages.connectionsNetworkError));
    } finally {
      setLoading(false);
    }
  }, [client, messages.connectionsNetworkError]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    if (operationMessage || actionError) outcomeRef.current?.focus();
  }, [actionError, operationMessage]);

  const actionKey = (action: ConnectionAction): string =>
    action.kind === 'disconnect'
      ? `disconnect:${action.connectionId}`
      : `connect:${action.providerInstanceId}`;

  const setActionBusy = (
    action: ConnectionAction,
    busy: boolean,
  ): void => {
    const key = actionKey(action);
    setBusyActions(current => ({ ...current, [key]: busy }));
  };

  const performAction = async (action: ConnectionAction): Promise<void> => {
    const key = actionKey(action);
    if (actionsInFlight.current.has(key)) return;
    actionsInFlight.current.add(key);
    setLastAction(action);
    setActionError(undefined);
    setOperationMessage('');
    setActionBusy(action, true);
    try {
      if (action.kind === 'connect') {
        const response = await client.startOAuthConsent({
          providerInstanceId: action.providerInstanceId,
          postConnectRedirectUri: '/ai-crew-suite/connections',
        });
        if ('status' in response) {
          setActionError({
            kind: 'unsupported',
            message: messages.externalConsentUnsupported,
            retryable: false,
          });
          return;
        }
        if (!isSafeAuthorizationUrl(response.authorizationUrl)) {
          setActionError({
            kind: 'unexpected',
            message: messages.connectionActionFailed,
            retryable: true,
          });
          return;
        }
        setOperationMessage(messages.redirectingForConsent);
        navigate(response.authorizationUrl);
        return;
      }
      const response = await client.revokeConnection(action.connectionId);
      if (response.status === 'revocation_pending') {
        setOperationMessage(messages.revocationPending);
        setActionError({
          kind: 'upstream',
          message: messages.revocationPendingRetry,
          retryable: response.retryable,
        });
        return;
      }
      setConnections(current =>
        current.filter(connection =>
          connection.connectionId !== response.connectionId
        ),
      );
      setOperationMessage(messages.disconnected);
    } catch (caught) {
      setActionError(classifyError(caught, messages.connectionActionFailed));
    } finally {
      actionsInFlight.current.delete(key);
      setActionBusy(action, false);
      actionButtons.current.get(key)?.focus();
    }
  };

  const registerButton = (
    key: string,
  ): React.RefCallback<HTMLButtonElement> => element => {
    if (element) actionButtons.current.set(key, element);
  };

  return (
    <Page themeId="tool">
      <Header title={messages.connectedAccounts} />
      <Content>
        <main aria-label={messages.connectedAccounts}>
          <Typography variant="h5" component="h1">
            {messages.connectedAccounts}
          </Typography>
          {(operationMessage || actionError) && (
            <div
              ref={outcomeRef}
              tabIndex={-1}
              role={actionError ? 'alert' : 'status'}
              aria-live="polite"
            >
              {operationMessage && <Typography>{operationMessage}</Typography>}
              {actionError && <Typography>{actionError.message}</Typography>}
              {actionError?.retryable && lastAction && (
                <Button
                  onClick={() => void performAction(lastAction)}
                  disabled={busyActions[actionKey(lastAction)]}
                >
                  {messages.retry}
                </Button>
              )}
            </div>
          )}
          {loading ? (
            <Typography role="status">{messages.loadingConnections}</Typography>
          ) : pageError ? (
            <section role="alert">
              <Typography>{pageError.message}</Typography>
              {pageError.retryable && (
                <Button onClick={() => void load()}>{messages.retry}</Button>
              )}
            </section>
          ) : (
            <>
              {brokerStatus?.mode === 'external-broker' && (
                <Typography component="p">
                  <strong>{messages.externalCredentialProvider}</strong>
                  {(brokerStatus.providerLabel ??
                    brokerStatus.externalProvider) !== undefined && (
                    <>
                      {': '}
                      <bdi>
                        {brokerStatus.providerLabel ??
                          brokerStatus.externalProvider}
                      </bdi>
                    </>
                  )}
                </Typography>
              )}
              {brokerStatus?.mode === 'external-broker' &&
                brokerStatus.capabilities.consent === 'unsupported' && (
                  <Typography role="note">
                    {messages.externalConsentUnavailable}
                  </Typography>
                )}
              {brokerStatus?.mode === 'external-broker' &&
                brokerStatus.capabilities.management === 'unsupported' && (
                  <Typography role="note">
                    {messages.externalManagementUnavailable}
                  </Typography>
                )}
              <Grid container spacing={3}>
                {providers.map(provider => {
                  const action: ConnectionAction = {
                    kind: 'connect',
                    providerInstanceId: provider.providerInstanceId,
                    displayName: provider.displayName,
                  };
                  const key = actionKey(action);
                  const brokerConsentSupported =
                    brokerStatus?.capabilities.consent !== 'unsupported';
                  const supported =
                    brokerConsentSupported &&
                    provider.consentMode !== 'unsupported';
                  return (
                    <Grid
                      item
                      xs={12}
                      md={6}
                      key={provider.providerInstanceId}
                    >
                      <InfoCard title={provider.displayName}>
                        <Typography>
                          {providerActionLabel(
                            provider,
                            messages.connectProvider,
                            messages.externalConsentManaged,
                            messages.unsupportedConsentMode,
                          )}
                        </Typography>
                        {supported ? (
                          <Button
                            ref={registerButton(key)}
                            color="primary"
                            disabled={busyActions[key]}
                            onClick={() => void performAction(action)}
                          >
                            {busyActions[key]
                              ? messages.connecting
                              : messages.connectProvider}
                          </Button>
                        ) : null}
                      </InfoCard>
                    </Grid>
                  );
                })}
              </Grid>
              {connections.length === 0 ? (
                brokerStatus?.capabilities.management === 'unsupported' ? null : (
                  <Typography role="status">
                    {messages.noConnections}
                  </Typography>
                )
              ) : (
                <section aria-label={messages.connectedAccounts}>
                  {connections.map(connection => {
                    const disconnect: ConnectionAction = {
                      kind: 'disconnect',
                      connectionId: connection.connectionId,
                      displayName: connection.displayName,
                    };
                    const disconnectKey = actionKey(disconnect);
                    const reconnect: ConnectionAction = {
                      kind: 'connect',
                      providerInstanceId: connection.providerInstanceId,
                      displayName: connection.displayName,
                    };
                    const reconnectKey = actionKey(reconnect);
                    const needsReconnect =
                      connection.status === 'expired' ||
                      connection.status === 'insufficient_permission' ||
                      connection.status === 'reconnect_required';
                    const reconnectProvider = providers.find(provider =>
                      provider.providerInstanceId ===
                        connection.providerInstanceId &&
                      provider.consentMode !== 'unsupported' &&
                      brokerStatus?.capabilities.consent !== 'unsupported'
                    );
                    return (
                      <InfoCard
                        key={connection.connectionId}
                        title={connection.displayName}
                      >
                        <dl>
                          <dt>{messages.providerInstance}</dt>
                          <dd><bdi>{connection.providerInstanceId}</bdi></dd>
                          <dt>{messages.providerAccount}</dt>
                          <dd><bdi>{connection.providerAccountDisplay}</bdi></dd>
                          <dt>{messages.standing}</dt>
                          <dd>{connection.standing}</dd>
                          <dt>{messages.status}</dt>
                          <dd>{connection.status}</dd>
                          <dt>{messages.grantedScopes}</dt>
                          <dd>
                            <bdi>{connection.grantedScopes.join(', ')}</bdi>
                          </dd>
                          <dt>{messages.lastUsed}</dt>
                          <dd>
                            <time dateTime={connection.lastUsedAtUtc}>
                              {formatLastUsed(connection.lastUsedAtUtc, locale)}
                            </time>
                          </dd>
                        </dl>
                        {needsReconnect && reconnectProvider && (
                          <Button
                            ref={registerButton(reconnectKey)}
                            disabled={busyActions[reconnectKey]}
                            onClick={() => void performAction(reconnect)}
                          >
                            {busyActions[reconnectKey]
                              ? messages.connecting
                              : messages.reconnect}
                          </Button>
                        )}
                        {connection.status !== 'revoked' &&
                          brokerStatus?.capabilities.management !==
                            'unsupported' && (
                          <Button
                            ref={registerButton(disconnectKey)}
                            color="secondary"
                            disabled={
                              busyActions[disconnectKey] ||
                              busyActions[reconnectKey]
                            }
                            onClick={() => setConfirmation({
                              action: disconnect,
                            })}
                          >
                            {busyActions[disconnectKey]
                              ? messages.disconnecting
                              : messages.disconnect}
                          </Button>
                        )}
                      </InfoCard>
                    );
                  })}
                </section>
              )}
            </>
          )}
        </main>
        <Dialog
          open={confirmation !== undefined}
          onClose={() => {
            setConfirmation(undefined);
          }}
          aria-labelledby="disconnect-confirmation-title"
        >
          <DialogTitle id="disconnect-confirmation-title">
            {messages.confirmDisconnect}
          </DialogTitle>
          <DialogContent>
            <Typography>
              {messages.disconnectConfirmation(
                confirmation?.action.displayName ?? '',
              )}
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button
              autoFocus
              onClick={() => setConfirmation(undefined)}
            >
              {messages.cancel}
            </Button>
            <Button
              color="secondary"
              disabled={
                confirmation !== undefined &&
                busyActions[actionKey(confirmation.action)]
              }
              onClick={() => {
                if (!confirmation) return;
                const action = confirmation.action;
                setConfirmation(undefined);
                void performAction(action);
              }}
            >
              {messages.disconnect}
            </Button>
          </DialogActions>
        </Dialog>
      </Content>
    </Page>
  );
}

/** Resolves the platform client and renders connected-account management. */
export function ConnectedAccountsPluginPage(): JSX.Element {
  const client = useApi(platformApiRef);
  return <ConnectionsPage client={client} />;
}
