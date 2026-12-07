import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { frameMatchesPlayback, orientationFromCoded, readVideoOrientation, rotationFromMatrix } from "./tryon-fit-orientation";

const VIDEO = new URL("../public/fixtures/VID_20261204_114431.mp4", import.meta.url);

describe("fixture video orientation", () => {
  it("reads a quarter turn from a display matrix", () => {
    expect(rotationFromMatrix([0, 1, 0, -1, 0, 0, 0, 0, 1])).toBe(90);
    expect(rotationFromMatrix([0, -1, 0, 1, 0, 0, 0, 0, 1])).toBe(270);
    expect(rotationFromMatrix([-1, 0, 0, 0, -1, 0, 0, 0, 1])).toBe(180);
    expect(rotationFromMatrix([1, 0, 0, 0, 1, 0, 0, 0, 1])).toBe(0);
  });

  it("rejects a coded landscape frame when playback is portrait", () => {
    const orientation = orientationFromCoded(1920, 1080, 90);
    expect(orientation.codedIsSideways).toBe(true);
    expect(orientation.displayWidth).toBe(1080);
    expect(orientation.displayHeight).toBe(1920);
    expect(frameMatchesPlayback(1920, 1080, orientation)).toBe(false);
    expect(frameMatchesPlayback(1080, 1920, orientation)).toBe(true);
  });

  it("reads VID_20261204 upright after the 270 degree display matrix", () => {
    const orientation = readVideoOrientation(fileURLToPath(VIDEO));
    expect(orientation).toEqual({
      codedWidth: 1920,
      codedHeight: 1080,
      rotationDegrees: 270,
      displayWidth: 1080,
      displayHeight: 1920,
      codedIsSideways: true,
    });
    expect(frameMatchesPlayback(orientation.codedWidth, orientation.codedHeight, orientation)).toBe(false);
    expect(frameMatchesPlayback(orientation.displayWidth, orientation.displayHeight, orientation)).toBe(true);
  });
});
