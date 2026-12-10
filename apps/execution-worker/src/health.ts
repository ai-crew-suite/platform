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
import { createServer, type Server } from 'node:http';

/** Pod-local execution-worker readiness state. */
export class WorkerHealth {
  private status: 'starting' | 'ready' | 'draining' = 'starting';
  private readonly server: Server;

  public constructor(private readonly port: number, private readonly host?: string) {
    this.server = createServer((request, response) => {
      if (request.url !== '/healthz' && request.url !== '/readyz') {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.setHeader('content-type', 'application/json');
      const live = request.url === '/healthz';
      response.statusCode = live || this.status === 'ready' ? 200 : 503;
      response.end(JSON.stringify({
        status: live ? 'live' : this.status,
        brokerPolling: false,
      }));
    });
  }

  /** Marks the worker ready after bootstrap and registration finish. */
  public setReady(): void {
    this.status = 'ready';
  }

  /** Removes the worker from readiness before polling stops during drain. */
  public setNotReady(): void {
    this.status = 'draining';
  }

  /** Starts the pod-local health listener. */
  public async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => resolve());
    });
  }

  /** Stops the health listener during drain. */
  public async stop(): Promise<void> {
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}
