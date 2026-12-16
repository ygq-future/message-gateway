import { parentPort, Worker, workerData } from 'node:worker_threads';

const WORKER_KIND = 'mg-task';

interface Request<Input> {
  id: number;
  input: Input;
}

type Response<Output> = { id: number; output: Output } | { id: number; error: string };

/** A task failed while the worker itself is still operational. */
export class TaskError extends Error {}

/** Each owner controls its worker's lifetime. A worker exit rejects all outstanding requests. */
export class TaskWorker<Input, Output> {
  private readonly worker: Worker;
  private sequence = 0;
  private readonly requests = new Map<
    number,
    {
      resolve: (output: Output) => void;
      reject: (error: Error) => void;
    }
  >();
  private failure?: Error;

  constructor(entry: URL) {
    this.worker = new Worker(entry, { workerData: WORKER_KIND });
    this.worker.on('message', (reply: Response<Output>) => {
      const request = this.requests.get(reply.id);
      if (!request) return;
      this.requests.delete(reply.id);
      if ('error' in reply) request.reject(new TaskError(reply.error));
      else request.resolve(reply.output);
    });
    this.worker.on('error', (error) =>
      this.fail(error instanceof Error ? error : new Error(String(error))),
    );
    this.worker.on('messageerror', (error) => this.fail(error));
    this.worker.on('exit', (code) => this.fail(new Error(`Worker exited with code ${code}`)));
  }

  run(input: Input, transfer?: ArrayBuffer[]): Promise<Output> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    const { promise, resolve, reject } = Promise.withResolvers<Output>();
    this.requests.set(id, { resolve, reject });
    try {
      this.worker.postMessage({ id, input } satisfies Request<Input>, transfer);
    } catch (error) {
      this.requests.delete(id);
      reject(error);
    }
    return promise;
  }

  async close(): Promise<void> {
    this.fail(new Error('Worker closed'));
    await this.worker.terminate();
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const request of this.requests.values()) request.reject(this.failure);
    this.requests.clear();
  }
}

export function serveTasks<Input, Output>(execute: (input: Input) => Promise<Output>): void {
  const port = parentPort;
  if (!port || workerData !== WORKER_KIND) return;
  port.on('message', ({ id, input }: Request<Input>) => {
    void execute(input).then(
      (output) => port.postMessage({ id, output } satisfies Response<Output>),
      (error: unknown) => {
        port.postMessage({
          id,
          error: error instanceof Error ? error.message : String(error),
        } satisfies Response<Output>);
      },
    );
  });
}
