export type ScheduledFrame = {
  frameId: number;
  mediaTimeSec: number;
};

export type ScheduleSubmitResult = {
  status: "started" | "queued" | "ignored";
  droppedFrameId: number | null;
};

export type ScheduleCompleteResult = {
  apply: boolean;
  next: ScheduledFrame | null;
};

/**
 * One running inference and one waiting frame.
 * A newer frame replaces the waiting frame. The same media time is not scheduled twice.
 * Results from another session, or an older frame than the one already applied, are ignored.
 */
export function createInferenceSchedule() {
  let sessionId = 1;
  let running: ScheduledFrame | null = null;
  let waiting: ScheduledFrame | null = null;
  let appliedFrameId = 0;
  let latestMediaTimeSec: number | null = null;

  return {
    sessionId: () => sessionId,
    submit(frame: ScheduledFrame): ScheduleSubmitResult {
      const duplicate = frame.mediaTimeSec === latestMediaTimeSec
        || frame.mediaTimeSec === running?.mediaTimeSec
        || frame.mediaTimeSec === waiting?.mediaTimeSec;
      if (duplicate) return { status: "ignored", droppedFrameId: null };
      latestMediaTimeSec = frame.mediaTimeSec;
      if (!running) {
        running = { ...frame };
        return { status: "started", droppedFrameId: null };
      }
      const droppedFrameId = waiting?.frameId ?? null;
      waiting = { ...frame };
      return { status: "queued", droppedFrameId };
    },
    complete(result: { sessionId: number; frameId: number }): ScheduleCompleteResult {
      if (result.sessionId !== sessionId) return { apply: false, next: null };
      if (!running || result.frameId !== running.frameId || result.frameId < appliedFrameId) {
        return { apply: false, next: null };
      }
      appliedFrameId = result.frameId;
      running = waiting;
      waiting = null;
      return { apply: true, next: running ? { ...running } : null };
    },
    stop() {
      sessionId += 1;
      running = null;
      waiting = null;
      appliedFrameId = 0;
      latestMediaTimeSec = null;
    },
  };
}

export type InferenceSchedule = ReturnType<typeof createInferenceSchedule>;

/**
 * One animation callback may start one inference.
 * `deferred` was accepted earlier and has not been detected yet.
 * A newer source frame noticed in that same callback is only queued.
 */
export function claimDetect(
  schedule: InferenceSchedule,
  incoming: ScheduledFrame | null,
  deferred: ScheduledFrame | null,
): { run: ScheduledFrame | null } {
  if (deferred) {
    if (incoming) schedule.submit(incoming);
    return { run: deferred };
  }
  if (!incoming) return { run: null };
  const submitted = schedule.submit(incoming);
  if (submitted.status !== "started") return { run: null };
  return { run: incoming };
}

/**
 * Apply a finished inference only when the schedule accepts it.
 * A frame noticed while that inference was running becomes the next deferred job.
 */
export function finishDetect(
  schedule: InferenceSchedule,
  finished: { sessionId: number; frameId: number },
  noticedAfter: ScheduledFrame | null,
): { apply: boolean; deferred: ScheduledFrame | null } {
  const result = schedule.complete(finished);
  if (!result.apply) return { apply: false, deferred: null };
  if (result.next) {
    if (noticedAfter) schedule.submit(noticedAfter);
    return { apply: true, deferred: result.next };
  }
  if (!noticedAfter) return { apply: true, deferred: null };
  const submitted = schedule.submit(noticedAfter);
  if (submitted.status !== "started") return { apply: true, deferred: null };
  return { apply: true, deferred: noticedAfter };
}

/** A rejected completion leaves the pose that is already on screen. */
export function poseAfterComplete<T>(current: T, apply: boolean, next: T): T {
  return apply ? next : current;
}
