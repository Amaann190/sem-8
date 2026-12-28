// The placeholder creatives of the demo seed: valid PNG files, the same on every run.
import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import { drawPicture } from "../../artifacts/api-server/src/demo/pictures";

function read(png: Buffer) {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const length = png.readUInt32BE(33);
  expect(png.subarray(37, 41).toString("latin1")).toBe("IDAT");
  const rows = inflateSync(png.subarray(41, 41 + length));
  expect(rows.length).toBe((width * 3 + 1) * height);
  return { width, height };
}

describe("demo seed: pictures", () => {
  it("draws posts square, and reels and stories 9:16", () => {
    const square = read(drawPicture("square", 0, 1));
    expect(square.width).toBe(square.height);
    const tall = read(drawPicture("tall", 0, 1));
    expect(tall.width / tall.height).toBeCloseTo(9 / 16);
  });

  it("gives the same bytes for the same post, and other bytes for another variant or client", () => {
    const picture = drawPicture("proof", 1, 5);
    expect(drawPicture("proof", 1, 5).equals(picture)).toBe(true);
    expect(drawPicture("proof", 1, 6).equals(picture)).toBe(false);
    expect(drawPicture("proof", 3, 5).equals(picture)).toBe(false);
  });
});
