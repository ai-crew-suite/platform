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
import type { ReactNode } from 'react';
import {
  CatalogIcon,
  DashboardIcon,
  DocsIcon,
  Sidebar,
  SidebarItem,
  SidebarPage,
} from '@backstage/core-components';

/** Provides Backstage's application frame and AI Crew Suite navigation. */
export function Root({
  children,
}: {
  /** Routed content displayed beside the host navigation. */
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <SidebarPage>
      <Sidebar>
        <SidebarItem icon={CatalogIcon} to="/" text="Home" />
        <SidebarItem
          icon={DashboardIcon}
          to="/ai-crew-suite"
          text="Control Surfaces"
        />
        <SidebarItem
          icon={DocsIcon}
          to="/ai-crew-suite/runs"
          text="Run Inspector"
        />
      </Sidebar>
      <main>{children}</main>
    </SidebarPage>
  );
}
