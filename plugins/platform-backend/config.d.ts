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
interface ConfigSchema {
  aiCrewSuite?: {
    tokenBroker?: {
      mode?:
        | 'kms-envelope-custody'
        | 'external-broker'
        | 'ephemeral-interactive';
      baseUrl?: string;
      externalProvider?: string;
      externalConsentUrl?: string;
      allowedPostConnectOrigins?: string[];
      allowLoopbackPostConnectRedirect?: boolean;
      maxPendingConsentsPerPrincipal?: number;
      providerInstances?: Array<{
        providerInstanceId: string;
        displayName: string;
        dialectId: string;
        clientId: string;
        authorizationUrl: string;
        issuer: string;
        redirectUri: string;
        defaultScopes: string[];
        allowedScopes: string[];
        pkceMethod: 'S256';
      }>;
      /**
       * Legacy P1 lookup URL. Remove after configuration migration in P11.
       * @deprecated Use baseUrl with a mode and token.
       */
      connectionLookupUrl?: string;
      internalServiceToken?: string;
    };
  };
}
