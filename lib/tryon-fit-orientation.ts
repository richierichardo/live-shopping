import { openSync, readSync, closeSync, statSync } from "node:fs";

/** Coded pixels before a display matrix, and the upright size used by playback. */
export type VideoOrientation = {
  codedWidth: number;
  codedHeight: number;
  rotationDegrees: 0 | 90 | 180 | 270;
  displayWidth: number;
  displayHeight: number;
  /** True when the stored frame is landscape while playback is portrait, or the reverse. */
  codedIsSideways: boolean;
};

export type DisplayMatrix = [
  number, number, number,
  number, number, number,
  number, number, number,
];

function fixed16(value: number) {
  return value / 65536;
}

/** Quarter-turn from a 3x3 display matrix. Other matrices stay at 0. */
export function rotationFromMatrix(matrix: DisplayMatrix): 0 | 90 | 180 | 270 {
  const [a, b, , c, d] = matrix;
  if (Math.abs(a) < 0.2 && b > 0.8 && c < -0.8 && Math.abs(d) < 0.2) return 90;
  if (a < -0.8 && Math.abs(b) < 0.2 && Math.abs(c) < 0.2 && d < -0.8) return 180;
  if (Math.abs(a) < 0.2 && b < -0.8 && c > 0.8 && Math.abs(d) < 0.2) return 270;
  return 0;
}

export function displaySize(codedWidth: number, codedHeight: number, rotationDegrees: 0 | 90 | 180 | 270) {
  if (rotationDegrees === 90 || rotationDegrees === 270) {
    return { displayWidth: codedHeight, displayHeight: codedWidth };
  }
  return { displayWidth: codedWidth, displayHeight: codedHeight };
}

/**
 * A stored frame is sideways when its aspect does not match playback.
 * Baseline sampling must use the upright display size.
 */
export function orientationFromCoded(codedWidth: number, codedHeight: number, rotationDegrees: 0 | 90 | 180 | 270): VideoOrientation {
  const { displayWidth, displayHeight } = displaySize(codedWidth, codedHeight, rotationDegrees);
  const codedLandscape = codedWidth > codedHeight;
  const displayLandscape = displayWidth > displayHeight;
  return {
    codedWidth,
    codedHeight,
    rotationDegrees,
    displayWidth,
    displayHeight,
    codedIsSideways: codedLandscape !== displayLandscape,
  };
}

/** Reject a buffer that still has the coded aspect after playback should be upright. */
export function frameMatchesPlayback(frameWidth: number, frameHeight: number, orientation: VideoOrientation) {
  if (orientation.codedIsSideways) {
    const frameLandscape = frameWidth > frameHeight;
    const displayLandscape = orientation.displayWidth > orientation.displayHeight;
    return frameLandscape === displayLandscape;
  }
  return frameWidth === orientation.displayWidth && frameHeight === orientation.displayHeight
    || (frameWidth > frameHeight) === (orientation.displayWidth > orientation.displayHeight);
}

type Box = { type: string; start: number; content: number; end: number };

function readBoxes(file: number, start: number, end: number, fileSize: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  const header = Buffer.alloc(16);
  while (offset + 8 <= end) {
    readSync(file, header, 0, 8, offset);
    let size = header.readUInt32BE(0);
    const type = header.toString("ascii", 4, 8);
    let headerSize = 8;
    if (size === 1) {
      readSync(file, header, 0, 8, offset + 8);
      size = Number(header.readBigUInt64BE(0));
      headerSize = 16;
    } else if (size === 0) {
      size = fileSize - offset;
    }
    if (size < headerSize) break;
    boxes.push({ type, start: offset, content: offset + headerSize, end: offset + size });
    offset += size;
  }
  return boxes;
}

function childBoxes(file: number, box: Box, fileSize: number) {
  return readBoxes(file, box.content, box.end, fileSize);
}

function findNested(file: number, boxes: Box[], type: string, fileSize: number): Box | null {
  for (const box of boxes) {
    if (box.type === type) return box;
    if (box.type === "mdia" || box.type === "minf" || box.type === "stbl") {
      const found = findNested(file, childBoxes(file, box, fileSize), type, fileSize);
      if (found) return found;
    }
  }
  return null;
}

function findTracks(file: number, boxes: Box[], fileSize: number): Box[] {
  const tracks: Box[] = [];
  for (const box of boxes) {
    if (box.type === "trak") tracks.push(box);
    if (box.type === "moov") tracks.push(...findTracks(file, childBoxes(file, box, fileSize), fileSize));
  }
  return tracks;
}

function readTkhd(file: number, box: Box): { matrix: DisplayMatrix; width: number; height: number } {
  const version = Buffer.alloc(1);
  readSync(file, version, 0, 1, box.content);
  const matrixAt = box.content + (version[0] === 1 ? 52 : 40);
  const raw = Buffer.alloc(36 + 8);
  readSync(file, raw, 0, raw.length, matrixAt);
  const matrix = Array.from({ length: 9 }, (_, index) => fixed16(raw.readInt32BE(index * 4))) as DisplayMatrix;
  return {
    matrix,
    width: fixed16(raw.readInt32BE(36)),
    height: fixed16(raw.readInt32BE(40)),
  };
}

function readStsdSize(file: number, box: Box): { width: number; height: number } | null {
  const header = Buffer.alloc(16);
  readSync(file, header, 0, 8, box.content);
  const count = header.readUInt32BE(4);
  if (count < 1) return null;
  readSync(file, header, 0, 8, box.content + 8);
  const entrySize = header.readUInt32BE(0);
  const sample = Buffer.alloc(Math.min(entrySize, 48));
  readSync(file, sample, 0, sample.length, box.content + 8);
  if (sample.length < 36) return null;
  return { width: sample.readUInt16BE(32), height: sample.readUInt16BE(34) };
}

/** Read the first video track. Does not decode mdat. */
export function readVideoOrientation(filePath: string): VideoOrientation {
  const fileSize = statSync(filePath).size;
  const file = openSync(filePath, "r");
  try {
    const top = readBoxes(file, 0, fileSize, fileSize);
    for (const trak of findTracks(file, top, fileSize)) {
      const children = childBoxes(file, trak, fileSize);
      const tkhd = children.find((box) => box.type === "tkhd");
      if (!tkhd) continue;
      const track = readTkhd(file, tkhd);
      if (track.width < 2 || track.height < 2) continue;
      const stsd = findNested(file, children, "stsd", fileSize);
      const coded = stsd ? readStsdSize(file, stsd) : null;
      const codedWidth = coded && coded.width > 0 ? coded.width : Math.round(track.width);
      const codedHeight = coded && coded.height > 0 ? coded.height : Math.round(track.height);
      const rotationDegrees = rotationFromMatrix(track.matrix);
      return orientationFromCoded(codedWidth, codedHeight, rotationDegrees);
    }
    throw new Error("video track header is missing");
  } finally {
    closeSync(file);
  }
}
