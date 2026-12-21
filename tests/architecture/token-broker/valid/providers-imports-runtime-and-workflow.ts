import type { OAuth2BrokerProvider } from '@ai-crew-suite/token-broker-providers';
import type { BrokerCredentialProvider } from '@ai-crew-suite/token-broker-runtime';
import type { CredentialIntent } from '@ai-crew-suite/workflow-core';

export type ProtocolGenericProvider = OAuth2BrokerProvider;
export type RuntimeProviderContract = BrokerCredentialProvider;
export type ProviderIntent = CredentialIntent;
