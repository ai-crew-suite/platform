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
import express, { type Request, type Response } from 'express';

export type TokenBrokerWorkloadAuthenticator = (
  request: Request,
) => Promise<boolean>;

export interface InternalRouteGuardOptions {
  readonly authenticateWorkload: TokenBrokerWorkloadAuthenticator;
  readonly maxConcurrentExchanges: number;
  readonly retryAfterSeconds: number;
}

type PermitRelease = () => void;

const permits = new WeakMap<Request, PermitRelease>();

class AdmissionLimiter {
  private active = 0;

  public constructor(private readonly maximum: number) {}

  public acquire(): PermitRelease | undefined {
    if (this.active >= this.maximum) return undefined;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }
}

function invalidLimit(options: InternalRouteGuardOptions): never {
  if (
    !Number.isSafeInteger(options.maxConcurrentExchanges) ||
    options.maxConcurrentExchanges < 1 ||
    options.maxConcurrentExchanges > 1_024 ||
    !Number.isSafeInteger(options.retryAfterSeconds) ||
    options.retryAfterSeconds < 1 ||
    options.retryAfterSeconds > 60
  ) {
    throw new TypeError('Internal route guard policy is invalid');
  }
  throw new TypeError('Internal route guard policy is invalid');
}

function releasePermit(request: Request): void {
  const release = permits.get(request);
  if (!release) return;
  permits.delete(request);
  release();
}

/** Installs no-store JSON, workload auth, and one shared route permit guard. */
export function createInternalRouteMiddleware(
  options: InternalRouteGuardOptions,
): readonly express.RequestHandler[] {
  if (
    !Number.isSafeInteger(options.maxConcurrentExchanges) ||
    options.maxConcurrentExchanges < 1 ||
    options.maxConcurrentExchanges > 1_024 ||
    !Number.isSafeInteger(options.retryAfterSeconds) ||
    options.retryAfterSeconds < 1 ||
    options.retryAfterSeconds > 60
  ) {
    return invalidLimit(options);
  }
  const limiter = new AdmissionLimiter(options.maxConcurrentExchanges);
  return Object.freeze([
    (_request: Request, response: Response, next: express.NextFunction) => {
      response.setHeader('Cache-Control', 'no-store');
      next();
    },
    (request: Request, response: Response, next: express.NextFunction) => {
      if (
        request.method === 'POST' &&
        !request.is('application/json')
      ) {
        response.status(415).json({ code: 'UNSUPPORTED_MEDIA_TYPE' });
        return;
      }
      next();
    },
    express.json({ limit: '64kb', type: 'application/json' }),
    async (request: Request, response: Response, next: express.NextFunction) => {
      try {
        if (!await options.authenticateWorkload(request)) {
          response.status(401).json({ code: 'UNAUTHENTICATED' });
          return;
        }
        next();
      } catch (error) {
        next(error);
      }
    },
    (request: Request, response: Response, next: express.NextFunction) => {
      const release = limiter.acquire();
      if (!release) {
        response
          .status(429)
          .setHeader('Retry-After', String(options.retryAfterSeconds))
          .json({ code: 'BROKER_CAPACITY_SATURATED' });
        return;
      }
      permits.set(request, release);
      response.once('close', () => releasePermit(request));
      next();
    },
  ]);
}

/** Releases one acquired internal-route permit on every handler exit. */
export async function withInternalRoutePermit(
  request: Request,
  handler: () => Promise<void>,
): Promise<void> {
  if (!permits.has(request)) {
    throw new TypeError('Internal route handler requires an admitted permit');
  }
  try {
    await handler();
  } finally {
    releasePermit(request);
  }
}
