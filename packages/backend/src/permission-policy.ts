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
import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { policyExtensionPoint } from '@backstage/plugin-permission-node/alpha';
import { AuthorizeResult } from '@backstage/plugin-permission-common';
import {
  BASELINE_USER_PERMISSIONS,
  type ControlPlanePermission,
} from '@ai-crew-suite/plugin-platform-backend';

/** Allows verified baseline user actions while retaining deny-by-default administration. */
export const denyByDefaultPermissionPolicy = createBackendModule({
  pluginId: 'permission',
  moduleId: 'ai-crew-suite-deny-by-default-policy',
  register(reg) {
    reg.registerInit({
      deps: {
        policy: policyExtensionPoint,
        logger: coreServices.logger,
      },
      async init({ policy, logger }) {
        policy.setPolicy({
          async handle(request, user) {
            if (
              user?.credentials &&
              BASELINE_USER_PERMISSIONS.has(
                request.permission.name as ControlPlanePermission,
              )
            ) {
              return { result: AuthorizeResult.ALLOW };
            }
            return { result: AuthorizeResult.DENY };
          },
        });
        logger.info('AI Crew Suite restrictive permission policy installed');
      },
    });
  },
});
