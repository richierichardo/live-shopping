/**
 * Sample VID_20261204 at 10 Hz through the browser video element.
 * Playback applies the display matrix, so a sideways coded frame is not stored.
 * Run: node scripts/freeze-fit-landmarks.mjs
 * Then open http://127.0.0.1:4017/ and wait for the page to finish.
 */
import { createServer } from "node:http";
import { createReadStream, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const videoPath = resolve(root, "public/fixtures/VID_20261204_114431.mp4");
const outPath = resolve(root, "public/fixtures/VID_20261204_114431.landmarks.json");
const progressPath = resolve(root, "public/fixtures/VID_20261204_114431.landmarks.progress.json");
const port = 4017;

const page = `<!doctype html>
<meta charset="utf-8">
<title>Freeze fit landmarks</title>
<p id="status">starting</p>
<script type="module">
const status = document.querySelector("#status");
const note = (text) => { status.textContent = text; console.log(text); };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const pack = (list) => list ? list.map((point) => [
  Math.round(point.x * 1e6) / 1e6,
  Math.round(point.y * 1e6) / 1e6,
  Math.round((point.z || 0) * 1e6) / 1e6,
  Math.round((point.visibility ?? 0) * 1e4) / 1e4,
]) : null;

try {
  const vision = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/+esm");
  const fileset = await vision.FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm");
  const model = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
  let delegate = "GPU";
  let landmarker;
  try {
    landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: model, delegate: "GPU" },
      runningMode: "IMAGE",
      numPoses: 1,
    });
  } catch (error) {
    delegate = "CPU";
    landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: model, delegate: "CPU" },
      runningMode: "IMAGE",
      numPoses: 1,
    });
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = "/video";
  await new Promise((resolve, reject) => {
    video.onloadeddata = () => resolve();
    video.onerror = () => reject(new Error("video failed"));
  });
  const playbackWidth = video.videoWidth;
  const playbackHeight = video.videoHeight;
  if (!(playbackHeight > playbackWidth)) {
    throw new Error("playback frame is sideways " + playbackWidth + "x" + playbackHeight);
  }
  const canvas = document.createElement("canvas");
  canvas.width = playbackWidth;
  canvas.height = playbackHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const samples = [];
  const durationMs = Math.floor(video.duration * 1000);
  const seek = (timeSec) => new Promise((resolve) => {
    if (Math.abs(video.currentTime - timeSec) < 0.001 && video.readyState >= 2) {
      resolve();
      return;
    }
    const done = () => { video.removeEventListener("seeked", done); resolve(); };
    video.addEventListener("seeked", done);
    video.currentTime = timeSec;
  });
  for (let ms = 0; ms <= durationMs - 50; ms += 100) {
    const timeSec = ms / 1000;
    await seek(timeSec);
    context.drawImage(video, 0, 0, playbackWidth, playbackHeight);
    if (canvas.width !== playbackWidth || canvas.height !== playbackHeight) {
      throw new Error("drawn frame does not match playback");
    }
    const result = landmarker.detect(canvas);
    const landmarks = result.landmarks?.[0] ?? null;
    const world = result.worldLandmarks?.[0] ?? null;
    samples.push({
      timeSec,
      landmarks: landmarks && landmarks.length > 24 ? pack(landmarks) : null,
      world: world && world.length > 24 ? pack(world) : null,
    });
    if (samples.length % 20 === 0) {
      note(samples.length + " frames, delegate " + delegate);
      await post("/progress", { samples: samples.length, delegate, playbackWidth, playbackHeight });
    }
  }
  landmarker.close();
  const saved = await post("/landmarks", {
    version: 1,
    delegate,
    runningMode: "IMAGE",
    sdk: "@mediapipe/tasks-vision@1.2.2",
    displayWidth: playbackWidth,
    displayHeight: playbackHeight,
    durationSec: video.duration,
    sampleStepSec: 0.1,
    playbackMatchesUpright: true,
    samples,
  });
  note(saved.ok ? "saved " + samples.length : "save failed " + saved.status);
} catch (error) {
  note(String(error && error.message || error));
  await post("/progress", { error: String(error && error.message || error) });
}
</script>
`;

function sendVideo(request, response) {
  const size = statSync(videoPath).size;
  const range = request.headers.range;
  if (!range) {
    response.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": size,
      "Accept-Ranges": "bytes",
    });
    createReadStream(videoPath).pipe(response);
    return;
  }
  const [startText, endText] = range.replace("bytes=", "").split("-");
  const start = Number(startText);
  const end = endText ? Number(endText) : Math.min(start + 1024 * 1024 - 1, size - 1);
  response.writeHead(206, {
    "Content-Type": "video/mp4",
    "Content-Length": end - start + 1,
    "Content-Range": `bytes ${start}-${end}/${size}`,
    "Accept-Ranges": "bytes",
  });
  createReadStream(videoPath, { start, end }).pipe(response);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

const server = createServer(async (request, response) => {
  if (request.method === "GET" && (request.url === "/" || request.url === "/index.html")) {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(page);
    return;
  }
  if (request.method === "GET" && request.url === "/video") {
    sendVideo(request, response);
    return;
  }
  if (request.method === "POST" && (request.url === "/progress" || request.url === "/landmarks")) {
    const body = await readBody(request);
    const parsed = JSON.parse(body);
    if (request.url === "/landmarks") {
      if (!(parsed.displayHeight > parsed.displayWidth)) {
        response.writeHead(400);
        response.end("sideways");
        return;
      }
      writeFileSync(outPath, JSON.stringify(parsed));
      writeFileSync(progressPath, JSON.stringify({ done: true, samples: parsed.samples.length, delegate: parsed.delegate }));
      console.log("saved", parsed.samples.length, parsed.delegate, parsed.displayWidth + "x" + parsed.displayHeight);
    } else {
      writeFileSync(progressPath, JSON.stringify(parsed));
      console.log("progress", parsed.samples ?? parsed.error);
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end('{"ok":true}');
    return;
  }
  response.writeHead(404);
  response.end("missing");
});

server.listen(port, "127.0.0.1", () => {
  console.log("open http://127.0.0.1:" + port + "/");
});
