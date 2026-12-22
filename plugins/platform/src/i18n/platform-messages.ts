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

/** Fixed regulated-deployment design posture; this is not a certification claim. */
export const COMPLIANCE_POSTURE = 'Designed-For Regulated Deployments' as const;

/** Disclaimer paired with the platform compliance design posture. */
export const COMPLIANCE_DISCLAIMER =
  'Design posture only; this service is not a certification or compliance attestation.' as const;

/** Localized presentation text used by the Track 5 control-plane surfaces. */
export interface PlatformMessages {
  readonly complianceLabel: string;
  readonly complianceDisclaimer: string;
  readonly runInspector: string;
  readonly loadingRun: string;
  readonly runNotFound: string;
  readonly forbidden: string;
  readonly unableToLoadRun: string;
  readonly noRunSelected: string;
  readonly confirmingStart: string;
  readonly reconcilingDispatch: string;
  readonly graph: string;
  readonly graphSteps: string;
  readonly timeline: string;
  readonly noPersistedEvents: string;
  readonly persistedRunEvents: string;
  readonly provenance: string;
  readonly runProvenance: string;
  readonly usageAndCost: string;
  readonly runUsage: string;
  readonly goalReconciliation: string;
  readonly goalTimeline: string;
  readonly terminalOutcome: string;
  readonly executionTrace: string;
  readonly traceId: string;
  readonly copyTraceId: string;
  readonly openTraceViewer: string;
  readonly openTemporalWorkflow: string;
  readonly sourcesAndCitations: string;
  readonly availableSources: string;
  readonly selectedSources: string;
  readonly retrievedSources: string;
  readonly promptIncludedSources: string;
  readonly citedSources: string;
  readonly noSourcesAtStage: string;
  readonly source: string;
  readonly revision: string;
  readonly state: string;
  readonly exclusionReason: string;
  readonly omissionReason: string;
  readonly partialContext: string;
  readonly contextCompleteness: string;
  readonly omittedRanges: string;
  readonly attachments: string;
  readonly complete: string;
  readonly incomplete: string;
  readonly launchWorkflow: string;
  readonly launch: string;
  readonly resolved: string;
  readonly reauthorize: string;
  readonly resolve: string;
  readonly approvalAction: string;
  readonly clarificationAction: string;
  readonly reauthorizationAction: string;
  readonly runs: string;
  readonly run: string;
  readonly status: string;
  readonly nextPage: string;
  readonly finopsUsage: string;
  readonly usage: string;
  readonly operatorFleetHealth: string;
  readonly fleetHealth: string;
  readonly platformControls: string;
  readonly loadingControls: string;
  readonly controlsUnavailable: string;
  readonly policyKillSwitch: string;
  readonly enabled: string;
  readonly disabled: string;
  readonly version: string;
  readonly enableKillSwitch: string;
  readonly disableKillSwitch: string;
  readonly pendingInteractions: string;
  readonly noPendingInteractions: string;
  readonly operatorFeedback: string;
  readonly feedback: string;
  readonly selectRunForFeedback: string;
  readonly feedbackRecorded: string;
  readonly thumbsUp: string;
  readonly thumbsDown: string;
  readonly memoryManagement: string;
  readonly memory: string;
  readonly createMemory: string;
  readonly memoryText: string;
  readonly stageMemory: string;
  readonly noManagedMemories: string;
  readonly delete: string;
  readonly selectRunForInteraction: string;
  readonly unableToUpdateKillSwitch: string;
  readonly unableToSettleInteraction: string;
  readonly unableToSubmitFeedback: string;
  readonly unableToCreateMemory: string;
  readonly unableToDeleteMemory: string;
  readonly followUpSuggestions: string;
  readonly suggestionsUnavailable: string;
  readonly connectedAccounts: string;
  readonly loadingConnections: string;
  readonly noConnections: string;
  readonly providerInstance: string;
  readonly providerAccount: string;
  readonly standing: string;
  readonly grantedScopes: string;
  readonly lastUsed: string;
  readonly connectProvider: string;
  readonly connecting: string;
  readonly reconnect: string;
  readonly disconnect: string;
  readonly disconnecting: string;
  readonly disconnected: string;
  readonly confirmDisconnect: string;
  readonly disconnectConfirmation: (providerName: string) => string;
  readonly cancel: string;
  readonly retry: string;
  readonly revocationPending: string;
  readonly revocationPendingRetry: string;
  readonly externalConsentManaged: string;
  readonly externalConsentUnsupported: string;
  readonly unsupportedConsentMode: string;
  readonly connectionsNetworkError: string;
  readonly connectionActionFailed: string;
  readonly redirectingForConsent: string;
  readonly awaitingReauth: string;
  readonly reauthRequired: (providerName: string) => string;
  readonly reauthStarting: string;
  readonly reauthResuming: string;
  readonly reauthVerificationPending: string;
  readonly reauthResumed: string;
  readonly reauthStartFailed: string;
  readonly reauthResumeFailed: string;
  readonly reauthorizing: string;
}

const en: PlatformMessages = {
  complianceLabel: 'Platform compliance posture',
  complianceDisclaimer: COMPLIANCE_DISCLAIMER,
  runInspector: 'Run inspector',
  loadingRun: 'Loading run…',
  runNotFound: 'Run not found',
  forbidden: 'Forbidden',
  unableToLoadRun: 'Unable to load run',
  noRunSelected: 'No run selected',
  confirmingStart: 'Start outcome being confirmed',
  reconcilingDispatch: 'Dispatch status is being reconciled.',
  graph: 'Graph',
  graphSteps: 'Graph steps',
  timeline: 'Timeline',
  noPersistedEvents: 'No persisted run events',
  persistedRunEvents: 'Persisted run events',
  provenance: 'Provenance',
  runProvenance: 'Run provenance',
  usageAndCost: 'Usage and cost',
  runUsage: 'Run usage',
  goalReconciliation: 'Goal reconciliation',
  goalTimeline: 'Goal timeline',
  terminalOutcome: 'Terminal outcome',
  executionTrace: 'Execution trace',
  traceId: 'Trace ID',
  copyTraceId: 'Copy trace ID',
  openTraceViewer: 'Open trace viewer',
  openTemporalWorkflow: 'Open Temporal workflow',
  sourcesAndCitations: 'Sources and citations',
  availableSources: 'Available sources',
  selectedSources: 'Selected sources',
  retrievedSources: 'Retrieved sources',
  promptIncludedSources: 'Prompt-included sources',
  citedSources: 'Cited sources',
  noSourcesAtStage: 'No sources at this stage',
  source: 'Source',
  revision: 'Revision',
  state: 'State',
  exclusionReason: 'Exclusion reason',
  omissionReason: 'Omission reason',
  partialContext: 'Retrieval was partially degraded; the displayed context may be incomplete.',
  contextCompleteness: 'Context provenance',
  omittedRanges: 'Omitted ranges',
  attachments: 'Attachments',
  complete: 'Complete',
  incomplete: 'Incomplete',
  launchWorkflow: 'Launch workflow',
  launch: 'Launch',
  resolved: 'Resolved',
  reauthorize: 'Re-authorize',
  resolve: 'Resolve',
  approvalAction: 'Approval action',
  clarificationAction: 'Clarification action',
  reauthorizationAction: 'Re-authorization action',
  runs: 'Runs',
  run: 'Run',
  status: 'Status',
  nextPage: 'Next page',
  finopsUsage: 'FinOps usage',
  usage: 'Usage',
  operatorFleetHealth: 'Operator fleet health',
  fleetHealth: 'Fleet health',
  platformControls: 'Platform controls',
  loadingControls: 'Loading control surfaces…',
  controlsUnavailable: 'Some control surfaces are unavailable.',
  policyKillSwitch: 'Policy kill switch',
  enabled: 'Enabled',
  disabled: 'Disabled',
  version: 'version',
  enableKillSwitch: 'Enable kill switch',
  disableKillSwitch: 'Disable kill switch',
  pendingInteractions: 'Pending interactions',
  noPendingInteractions: 'No pending interactions',
  operatorFeedback: 'Operator feedback',
  feedback: 'Feedback',
  selectRunForFeedback: 'Select a run to submit feedback',
  feedbackRecorded: 'Feedback recorded',
  thumbsUp: 'Thumbs up',
  thumbsDown: 'Thumbs down',
  memoryManagement: 'Memory management',
  memory: 'Memory',
  createMemory: 'Create memory',
  memoryText: 'Memory text',
  stageMemory: 'Stage memory',
  noManagedMemories: 'No managed memories',
  delete: 'Delete',
  selectRunForInteraction: 'A run must be selected before settling an interaction.',
  unableToUpdateKillSwitch: 'Unable to update kill switch.',
  unableToSettleInteraction: 'Unable to settle interaction.',
  unableToSubmitFeedback: 'Unable to submit feedback.',
  unableToCreateMemory: 'Unable to create memory.',
  unableToDeleteMemory: 'Unable to delete memory.',
  followUpSuggestions: 'Follow-up suggestions',
  suggestionsUnavailable: 'Follow-up suggestions are temporarily unavailable.',
  connectedAccounts: 'Connected Accounts',
  loadingConnections: 'Loading connected accounts…',
  noConnections: 'No connected accounts.',
  providerInstance: 'Provider instance',
  providerAccount: 'Provider account',
  standing: 'Standing',
  grantedScopes: 'Granted scopes',
  lastUsed: 'Last used',
  connectProvider: 'Connect Provider',
  connecting: 'Connecting…',
  reconnect: 'Reconnect',
  disconnect: 'Disconnect',
  disconnecting: 'Disconnecting…',
  disconnected: 'Disconnected',
  confirmDisconnect: 'Disconnect provider?',
  disconnectConfirmation: providerName =>
    `Disconnect ${providerName}? The account can be connected again later.`,
  cancel: 'Cancel',
  retry: 'Retry',
  revocationPending: 'Revocation Pending',
  revocationPendingRetry:
    'Revocation is still pending. Retry when the provider is available.',
  externalConsentManaged: 'External consent is managed by the configured provider.',
  externalConsentUnsupported: 'This provider is not supported for browser consent.',
  unsupportedConsentMode: 'Unsupported mode',
  connectionsNetworkError: 'Unable to load connected accounts.',
  connectionActionFailed: 'Unable to update the connected account.',
  redirectingForConsent: 'Opening the provider authorization page…',
  awaitingReauth: 'Reauthorization required',
  reauthRequired: providerName =>
    `The run is suspended until ${providerName} is reauthorized.`,
  reauthStarting: 'Starting provider reauthorization…',
  reauthResuming: 'Verifying the provider connection and resuming the run…',
  reauthVerificationPending:
    'The connection is being verified. You can retry this check.',
  reauthResumed: 'Reauthorization completed; the run has resumed.',
  reauthStartFailed: 'Unable to start provider reauthorization.',
  reauthResumeFailed: 'Unable to resume the run after reauthorization.',
  reauthorizing: 'Reauthorizing…',
};

const es: PlatformMessages = {
  ...en,
  complianceLabel: 'Postura de cumplimiento de la plataforma',
  runInspector: 'Inspector de ejecución',
  loadingRun: 'Cargando ejecución…',
  runNotFound: 'Ejecución no encontrada',
  noRunSelected: 'No se seleccionó ninguna ejecución',
  sourcesAndCitations: 'Fuentes y citas',
  traceId: 'ID de traza',
  copyTraceId: 'Copiar ID de traza',
  openTraceViewer: 'Abrir visor de trazas',
  availableSources: 'Fuentes disponibles',
  selectedSources: 'Fuentes seleccionadas',
  retrievedSources: 'Fuentes recuperadas',
  promptIncludedSources: 'Fuentes incluidas en la solicitud',
  citedSources: 'Fuentes citadas',
  platformControls: 'Controles de la plataforma',
  launchWorkflow: 'Iniciar flujo de trabajo',
  launch: 'Iniciar',
  followUpSuggestions: 'Sugerencias de seguimiento',
  suggestionsUnavailable: 'Las sugerencias de seguimiento no están disponibles temporalmente.',
};

const ar: PlatformMessages = {
  ...en,
  complianceLabel: 'وضع امتثال المنصة',
  runInspector: 'فاحص التشغيل',
  sourcesAndCitations: 'المصادر والاستشهادات',
  platformControls: 'عناصر التحكم في المنصة',
  followUpSuggestions: 'اقتراحات المتابعة',
  suggestionsUnavailable: 'اقتراحات المتابعة غير متاحة مؤقتًا.',
};

const resources: Readonly<Record<'en' | 'es' | 'ar', PlatformMessages>> = {
  en,
  es,
  ar,
};

/** Resolves a BCP 47 locale to a supported language tag with safe English fallback. */
export function platformLanguageTag(locale?: string): 'en' | 'es' | 'ar' {
  if (!locale) return 'en';
  try {
    const language = new Intl.Locale(locale).language;
    return language === 'es' || language === 'ar'
      ? language
      : 'en';
  } catch {
    return 'en';
  }
}

/** Resolves a BCP 47 locale to a supported resource, safely falling back to English. */
export function getPlatformMessages(locale?: string): PlatformMessages {
  return resources[platformLanguageTag(locale)];
}

/** Resolves document direction without allowing locale input to affect authorization. */
export function platformLanguageDirection(locale?: string): 'ltr' | 'rtl' {
  return platformLanguageTag(locale) === 'ar' ? 'rtl' : 'ltr';
}
