export function createPoseWorker() {
  return new Worker(new URL("../workers/pose-landmarker.worker.ts", import.meta.url));
}
