/**
 * Placeholder creatives for the demo posts: a soft gradient in the client's colours with a simple geometric motif,
 * drawn and encoded as PNG with nothing but node:zlib. The same arguments always give the same bytes.
 */
import { deflateSync } from "node:zlib";
import { createRandom, type Random } from "./values";

type Rgb = [number, number, number];
/** Distance to the edge of a shape: negative inside. Units: half of the shorter picture side is 1. */
type Distance = (x: number, y: number) => number;
interface Shape {
  distance: Distance;
  color: Rgb;
  alpha: number;
}

/** square: posts and carousels, tall (9:16): reels and stories, footage: a still from the shoot, proof: a phone screenshot. */
export type PictureKind = "square" | "tall" | "footage" | "proof";

const SIZES: Record<PictureKind, [number, number]> = { square: [540, 540], tall: [405, 720], footage: [640, 360], proof: [360, 640] };

/** Much faster than Math.hypot, which matters for half a million pixels. */
const length = (x: number, y: number) => Math.sqrt(x * x + y * y);

const circle = (cx: number, cy: number, r: number): Distance => (x, y) => length(x - cx, y - cy) - r;
const ring = (cx: number, cy: number, r: number, width: number): Distance => (x, y) => Math.abs(length(x - cx, y - cy) - r) - width / 2;
const box = (cx: number, cy: number, halfW: number, halfH: number, round = 0): Distance => (x, y) => {
  const dx = Math.abs(x - cx) - halfW + round;
  const dy = Math.abs(y - cy) - halfH + round;
  return length(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - round;
};
const diamond = (cx: number, cy: number, halfW: number, halfH: number): Distance => (x, y) =>
  (Math.abs(x - cx) / halfW + Math.abs(y - cy) / halfH - 1) * ((halfW * halfH) / length(halfW, halfH));
const arch = (cx: number, bottom: number, halfW: number, height: number): Distance => (x, y) => {
  const top = bottom - height + halfW;
  return y < top ? length(x - cx, y - top) - halfW : Math.max(Math.abs(x - cx) - halfW, y - bottom);
};
const turned = (shape: Distance, angle: number): Distance => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return (x, y) => shape(x * c + y * s, y * c - x * s);
};

const WHITE: Rgb = [255, 255, 255];

interface Look {
  from: Rgb;
  to: Rgb;
  accent: Rgb;
  motif(random: Random, accent: Rgb): Shape[];
}

/** One look per client, by the client's position in demo/sales.ts. */
const LOOKS: Record<number, Look> = {
  // Moonbeam Bakery: cake layers under a moon.
  0: {
    from: [250, 214, 190], to: [214, 118, 128], accent: [122, 52, 74],
    motif: (random, accent) => {
      const layers = random.int(3, 4);
      const shapes: Shape[] = [{ distance: circle(0.42 - random.next() * 0.84, -0.52, 0.17), color: WHITE, alpha: 0.85 }];
      for (let i = 0; i < layers; i++) {
        shapes.push({ distance: box(0, 0.52 - i * 0.21, 0.58 - i * 0.12, 0.09, 0.05), color: i % 2 ? WHITE : accent, alpha: i % 2 ? 0.8 : 0.75 });
      }
      return shapes;
    },
  },
  // Paper Kite Toys: a kite with its tail.
  1: {
    from: [150, 214, 240], to: [92, 112, 214], accent: [255, 196, 84],
    motif: (random, accent) => {
      const angle = 0.2 + random.next() * 0.45;
      const tail = [0.62, 0.78, 0.93].map((y, i) => ({ distance: turned(diamond((i % 2 ? 0.05 : -0.05), y - 0.1, 0.07, 0.045), angle), color: WHITE, alpha: 0.8 }));
      return [
        { distance: turned(diamond(0, -0.12, 0.42, 0.58), angle), color: accent, alpha: 0.9 },
        { distance: turned(diamond(0, -0.12, 0.2, 0.28), angle), color: WHITE, alpha: 0.75 },
        ...tail,
      ];
    },
  },
  // Saffron Submarine Cafe: portholes.
  2: {
    from: [252, 206, 104], to: [226, 118, 62], accent: [34, 92, 110],
    motif: (random, accent) => {
      const lift = random.next() * 0.3 - 0.15;
      return [-0.58, 0, 0.58].flatMap((x, i) => {
        const y = (i - 1) * lift;
        const r = i === 1 ? 0.27 : 0.2;
        return [
          { distance: circle(x, y, r), color: accent, alpha: 0.8 },
          { distance: ring(x, y, r + 0.05, 0.05), color: WHITE, alpha: 0.85 },
          { distance: circle(x - r * 0.35, y - r * 0.35, r * 0.2), color: WHITE, alpha: 0.6 },
        ];
      });
    },
  },
  // Quantum Mango Juices: orbiting drops.
  3: {
    from: [255, 224, 120], to: [240, 132, 70], accent: [64, 140, 88],
    motif: (random, accent) => {
      const start = random.next() * Math.PI * 2;
      const drops = [0, 1, 2].map((i) => {
        const a = start + (i * Math.PI * 2) / 3;
        return { distance: circle(Math.cos(a) * 0.58, Math.sin(a) * 0.58, 0.09 + i * 0.025), color: accent, alpha: 0.85 };
      });
      return [{ distance: ring(0, 0, 0.58, 0.025), color: WHITE, alpha: 0.7 }, { distance: circle(0, 0, 0.32), color: WHITE, alpha: 0.75 }, ...drops];
    },
  },
  // Whistling Teapot Hotels: a row of arched windows.
  4: {
    from: [170, 206, 196], to: [44, 88, 104], accent: [255, 214, 140],
    motif: (random, accent) => {
      const lit = random.int(0, 5);
      const shapes: Shape[] = [];
      for (let i = 0; i < 6; i++) {
        const x = ((i % 3) - 1) * 0.46;
        const bottom = i < 3 ? -0.06 : 0.62;
        shapes.push({ distance: arch(x, bottom, 0.16, 0.52), color: i === lit ? accent : WHITE, alpha: i === lit ? 0.95 : 0.45 });
      }
      return shapes;
    },
  },
  // Marble Otter Fitness: slanted bars that grow.
  6: {
    from: [196, 178, 236], to: [82, 62, 150], accent: [130, 236, 200],
    motif: (random, accent) => {
      const high = random.int(1, 4);
      return [0, 1, 2, 3, 4].map((i) => ({
        distance: turned(box((i - 2) * 0.27, 0, 0.08, 0.2 + i * 0.09, 0.08), 0.35),
        color: i === high ? accent : WHITE, alpha: i === high ? 0.95 : 0.6,
      }));
    },
  },
};

type Painter = (x: number, y: number) => Rgb;

function creative(client: number, variant: number, aspect: number): Painter {
  const look = LOOKS[client];
  if (!look) throw new Error(`No picture colours for client ${client}; add them to demo/pictures.ts`);
  const random = createRandom(client * 1000 + variant + 1);
  const angle = random.next() * Math.PI * 2;
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const reach = Math.abs(dx) * Math.max(aspect, 1) + Math.abs(dy) * Math.max(1 / aspect, 1);
  const glow: [number, number] = [random.next() * 1.4 - 0.7, random.next() * 1.4 - 0.7];
  const shapes = look.motif(random, look.accent);
  return (x, y) => {
    const t = Math.min(1, Math.max(0, (x * dx + y * dy) / (2 * reach) + 0.5));
    const near = Math.max(0, 1 - length(x - glow[0], y - glow[1]) / 1.1);
    const light = 0.22 * near * near;
    const out: Rgb = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const base = look.from[c] + (look.to[c] - look.from[c]) * t;
      out[c] = base + (255 - base) * light;
    }
    return cover(out, shapes, x, y);
  };
}

const EDGE = 0.004;

function cover(color: Rgb, shapes: Shape[], x: number, y: number): Rgb {
  for (const shape of shapes) {
    const amount = Math.min(1, Math.max(0, 0.5 - shape.distance(x, y) / (2 * EDGE))) * shape.alpha;
    if (amount > 0) for (let c = 0; c < 3; c++) color[c] += (shape.color[c] - color[c]) * amount;
  }
  return color;
}

/** The creative inside a plain social app screen; grey bars stand in for text. */
function screenshot(client: number, variant: number): Painter {
  const inner = creative(client, variant, 1);
  const grey: Rgb = [206, 210, 218];
  const furniture: Shape[] = [
    { distance: circle(-0.78, -1.42, 0.11), color: LOOKS[client].to, alpha: 1 },
    { distance: box(-0.3, -1.46, 0.3, 0.035, 0.03), color: [150, 156, 168], alpha: 1 },
    { distance: box(-0.4, -1.36, 0.2, 0.025, 0.02), color: grey, alpha: 1 },
    { distance: circle(-0.82, 1.1, 0.06), color: [226, 84, 104], alpha: 1 },
    { distance: ring(-0.62, 1.1, 0.05, 0.02), color: [150, 156, 168], alpha: 1 },
    { distance: box(-0.12, 1.28, 0.76, 0.03, 0.025), color: grey, alpha: 1 },
    { distance: box(-0.36, 1.4, 0.52, 0.03, 0.025), color: grey, alpha: 1 },
  ];
  const frame = box(0, -0.12, 1, 1);
  return (x, y) => (frame(x, y) < 0 ? inner(x, y + 0.12) : cover([250, 250, 252], furniture, x, y));
}

/** A neutral version of the look with a camera frame drawn over it. */
function footageStill(client: number, variant: number, aspect: number): Painter {
  const inner = creative(client, variant, aspect);
  const outer = box(0, 0, aspect - 0.12, 0.88);
  const marks: Shape[] = [
    { distance: (x, y) => Math.max(Math.abs(outer(x, y)) - 0.01, 0.25 - Math.min(Math.abs(x), aspect - 0.37), 0.6 - Math.abs(y), aspect - 0.45 - Math.abs(x)), color: WHITE, alpha: 0.9 },
    { distance: circle(aspect - 0.28, -0.74, 0.045), color: [230, 60, 60], alpha: 1 },
  ];
  return (x, y) => {
    const [r, g, b] = inner(x, y);
    const mean = (r + g + b) / 3;
    return cover([(r + mean) * 0.4, (g + mean) * 0.4, (b + mean) * 0.4], marks, x, y);
  };
}

export function drawPicture(kind: PictureKind, client: number, variant: number): Buffer {
  const [width, height] = SIZES[kind];
  const half = Math.min(width, height) / 2;
  const aspect = width / height;
  const paint = kind === "proof" ? screenshot(client, variant) : kind === "footage" ? footageStill(client, variant, aspect) : creative(client, variant, aspect);
  const pixels = Buffer.alloc(width * height * 3);
  let at = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const [r, g, b] = paint((column + 0.5 - width / 2) / half, (row + 0.5 - height / 2) / half);
      pixels[at++] = Math.round(r);
      pixels[at++] = Math.round(g);
      pixels[at++] = Math.round(b);
    }
  }
  return encodePng(width, height, pixels);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** 8-bit RGB; every row uses the "Up" filter, which suits smooth gradients. */
function encodePng(width: number, height: number, rgb: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    raw[start] = 2;
    for (let i = 0; i < stride; i++) raw[start + 1 + i] = rgb[y * stride + i] - (y > 0 ? rgb[(y - 1) * stride + i] : 0);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}
