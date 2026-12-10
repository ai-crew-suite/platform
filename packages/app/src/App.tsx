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
import { createApp } from '@backstage/app-defaults';
import { AppRouter } from '@backstage/core-app-api';
import { Content, Header, InfoCard, Page } from '@backstage/core-components';
import {
  FleetHealth,
  InteractionCard,
  RunInspector,
  RunsList,
  UsageSummary,
} from '@ai-crew-suite/plugin-platform';
import { Navigate, Route, Routes } from 'react-router-dom';
import { apis } from './apis';
import { Root } from './components/Root/Root';

function ControlSurfacesPage(): JSX.Element {
  return (
    <Page themeId="home">
      <Header title="AI Crew Suite" subtitle="Control surfaces" />
      <Content>
        <InfoCard title="Runs">
          <RunsList items={[]} />
        </InfoCard>
        <InfoCard title="Operator actions">
          <InteractionCard
            kind="clarification"
            title="No pending operator action"
            onResolve={() => undefined}
            resolved
          />
        </InfoCard>
        <InfoCard title="Usage">
          <UsageSummary />
        </InfoCard>
        <InfoCard title="Fleet health">
          <FleetHealth />
        </InfoCard>
      </Content>
    </Page>
  );
}

function RunInspectorPage(): JSX.Element {
  return (
    <Page themeId="home">
      <Header title="Run Inspector" subtitle="Persisted execution events" />
      <Content>
        <RunInspector state="empty" />
      </Content>
    </Page>
  );
}

const app = createApp({
  apis,
  configLoader: async () => [],
});

const AppRoot = app.createRoot(
  <AppRouter>
    <Root>
      <Routes>
        <Route path="/" element={<Navigate to="/ai-crew-suite" replace />} />
        <Route path="/ai-crew-suite" element={<ControlSurfacesPage />} />
        <Route path="/ai-crew-suite/runs" element={<RunInspectorPage />} />
        <Route path="*" element={<Navigate to="/ai-crew-suite" replace />} />
      </Routes>
    </Root>
  </AppRouter>,
);

/** Backstage app routes for the AI Crew Suite host shell. */
export function App(): JSX.Element {
  return <AppRoot />;
}
