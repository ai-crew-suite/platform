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
import type { Context } from '@opentelemetry/api';
import type {
  ReadableSpan,
  Span,
  SpanExporter,
  SpanProcessor,
} from '@opentelemetry/sdk-trace-base';

/** Counts dropped spans without attaching run, tenant, or trace identifiers. */
export interface DroppedSpanCounter {
  add(count: number, attributes: Readonly<{ reason: 'queue_full' | 'export_failed' }>): void;
}

/** Bounds optional OTLP export so collector outages cannot back-pressure work. */
export interface OptionalSpanProcessorOptions {
  readonly maxQueueSize: number;
  readonly maxExportBatchSize: number;
  readonly scheduledDelayMillis: number;
  readonly exportTimeoutMillis: number;
}

/**
 * Buffers spans in a finite queue and exports batches outside the Activity path.
 * Export failures are counted and discarded; they are never propagated to work.
 */
export class OptionalSpanProcessor implements SpanProcessor {
  private readonly queue: ReadableSpan[] = [];
  private readonly timer: ReturnType<typeof setInterval>;
  private activeExport?: Promise<void>;
  private stopped = false;

  public constructor(
    private readonly exporter: SpanExporter,
    private readonly options: OptionalSpanProcessorOptions,
    private readonly droppedSpans: DroppedSpanCounter,
  ) {
    if (
      !Number.isSafeInteger(options.maxQueueSize) ||
      options.maxQueueSize < 1 ||
      !Number.isSafeInteger(options.maxExportBatchSize) ||
      options.maxExportBatchSize < 1 ||
      options.maxExportBatchSize > options.maxQueueSize ||
      !Number.isSafeInteger(options.scheduledDelayMillis) ||
      options.scheduledDelayMillis < 1 ||
      !Number.isSafeInteger(options.exportTimeoutMillis) ||
      options.exportTimeoutMillis < 1
    ) {
      throw new TypeError('Invalid bounded telemetry processor options');
    }

    this.timer = setInterval(() => {
      void this.exportNextBatch();
    }, options.scheduledDelayMillis);
    this.timer.unref();
  }

  public onStart(_span: Span, _parentContext: Context): void {}

  public onEnd(span: ReadableSpan): void {
    if (this.stopped) return;
    if (this.queue.length >= this.options.maxQueueSize) {
      this.recordDrop(1, 'queue_full');
      return;
    }
    this.queue.push(span);
    if (this.queue.length >= this.options.maxExportBatchSize) {
      void this.exportNextBatch();
    }
  }

  public async forceFlush(): Promise<void> {
    while (this.queue.length > 0 || this.activeExport) {
      await this.exportNextBatch();
      if (this.activeExport) await this.activeExport;
    }
  }

  public async shutdown(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);

    let flushTimeout: ReturnType<typeof setTimeout> | undefined;
    const flushed = await Promise.race([
      this.forceFlush().then(() => true),
      new Promise<boolean>(resolve => {
        flushTimeout = setTimeout(() => resolve(false), this.options.exportTimeoutMillis);
        flushTimeout.unref();
      }),
    ]);
    if (flushTimeout) clearTimeout(flushTimeout);
    if (!flushed && this.queue.length > 0) {
      this.recordDrop(this.queue.length, 'export_failed');
      this.queue.length = 0;
    }

    let shutdownTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.exporter.shutdown(),
        new Promise<void>(resolve => {
          shutdownTimeout = setTimeout(resolve, this.options.exportTimeoutMillis);
          shutdownTimeout.unref();
        }),
      ]);
    } catch {
      this.recordDrop(1, 'export_failed');
    }
    if (shutdownTimeout) clearTimeout(shutdownTimeout);
  }

  private exportNextBatch(): Promise<void> {
    if (this.activeExport) return this.activeExport;
    if (this.queue.length === 0) return Promise.resolve();

    const batch = this.queue.splice(0, this.options.maxExportBatchSize);
    this.activeExport = new Promise<void>(resolve => {
      let completed = false;
      const finish = (successful: boolean) => {
        if (completed) return;
        completed = true;
        clearTimeout(timeout);
        if (!successful) {
          this.recordDrop(batch.length, 'export_failed');
        }
        resolve();
      };
      const timeout = setTimeout(
        () => finish(false),
        this.options.exportTimeoutMillis,
      );
      timeout.unref();

      try {
        this.exporter.export(batch, result => {
          finish(result.code === 0);
        });
      } catch {
        finish(false);
      }
    }).finally(() => {
      this.activeExport = undefined;
      if (this.queue.length > 0) void this.exportNextBatch();
    });
    return this.activeExport;
  }

  private recordDrop(
    count: number,
    reason: 'queue_full' | 'export_failed',
  ): void {
    try {
      this.droppedSpans.add(count, { reason });
    } catch {
      // Telemetry bookkeeping must never become an execution failure.
    }
  }
}
