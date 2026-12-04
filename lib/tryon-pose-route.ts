export const MAIN_THREAD_INFERENCE_PATH = "main-thread blocking";
export const WORKER_INFERENCE_PATH = "worker";

export type InferencePath = typeof MAIN_THREAD_INFERENCE_PATH | typeof WORKER_INFERENCE_PATH;

export type InferenceRoute = {
  path: InferencePath;
  workerAlive: boolean;
  reason: string | null;
  delegate: "GPU" | "CPU" | null;
};

/** Worker init either becomes the active path or leaves the blocking fallback. */
export function routeAfterWorkerAttempt(attempt: {
  started: boolean;
  delegate: "GPU" | "CPU" | null;
  reason: string | null;
}): InferenceRoute {
  if (attempt.started && attempt.delegate) {
    return {
      path: WORKER_INFERENCE_PATH,
      workerAlive: true,
      reason: attempt.reason,
      delegate: attempt.delegate,
    };
  }
  return {
    path: MAIN_THREAD_INFERENCE_PATH,
    workerAlive: false,
    reason: attempt.reason ?? "worker unavailable",
    delegate: null,
  };
}

export function closePoseResources(resources: Array<{ close?: () => void } | null | undefined>) {
  for (const resource of resources) {
    if (!resource?.close) continue;
    try {
      resource.close();
    } catch {
      // A transferred bitmap or an already closed mask still counts as released.
    }
  }
}

/** Close every held bitmap and mask when detection finishes, fails, or the session stops. */
export function settlePoseTransfer(
  outcome: "done" | "error" | "stop",
  resources: Array<{ close?: () => void } | null | undefined>,
) {
  closePoseResources(resources);
  return outcome;
}
