import type { ToneCurves } from '../types/edit';

/**
 * Monotone Fritsch-Carlson cubic Hermite spline matching Rust `pipeline::build_curve_lut` 1-to-1.
 */
export function buildCurveLut1D(points: [number, number][]): Float32Array {
  const lut = new Float32Array(256);
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255;
    return lut;
  }

  const n = pts.length;
  const dx = new Float32Array(n - 1);
  const dy = new Float32Array(n - 1);
  const slope = new Float32Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(pts[i + 1][0] - pts[i][0], 1e-5);
    dy[i] = pts[i + 1][1] - pts[i][1];
    slope[i] = dy[i] / dx[i];
  }

  const m = new Float32Array(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = slope[i - 1] * slope[i] <= 0 ? 0 : 0.5 * (slope[i - 1] + slope[i]);
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slope[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / slope[i];
      const b = m[i + 1] / slope[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m[i] = t * a * slope[i];
        m[i + 1] = t * b * slope[i];
      }
    }
  }

  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= pts[0][0]) {
      lut[i] = Math.min(1, Math.max(0, pts[0][1]));
      continue;
    }
    if (x >= pts[n - 1][0]) {
      lut[i] = Math.min(1, Math.max(0, pts[n - 1][1]));
      continue;
    }
    let seg = 0;
    for (let j = 0; j < n - 1; j++) {
      if (x >= pts[j][0] && x <= pts[j + 1][0]) {
        seg = j;
        break;
      }
    }
    const h = dx[seg];
    const t = (x - pts[seg][0]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const y = h00 * pts[seg][1] + h10 * h * m[seg] + h01 * pts[seg + 1][1] + h11 * h * m[seg + 1];
    lut[i] = Math.min(1, Math.max(0, y));
  }
  return lut;
}

function sampleLut(lut: Float32Array, v: number): number {
  const f = Math.min(1, Math.max(0, v)) * 255;
  const i0 = Math.min(255, Math.floor(f));
  const i1 = Math.min(255, i0 + 1);
  const frac = f - i0;
  return lut[i0] * (1 - frac) + lut[i1] * frac;
}

/**
 * Builds a 256x1 RGBA8 texture packing optional RAW Auto-Matched base curve + RGB + per-channel curves:
 * R = red(rgb(auto(x))), G = green(rgb(auto(x))), B = blue(rgb(auto(x))), A = 255.
 * Matches Rust `pipeline::render_recipe_on_image_ex` 1-to-1.
 */
export function buildCombinedCurveTextureData(
  curves: ToneCurves,
  autoMatchPoints?: [number, number][] | null,
  autoMatchStrength01 = 0
): Uint8Array {
  const userRgbLut = buildCurveLut1D(curves.rgb);
  let rgbLut = userRgbLut;
  if (autoMatchPoints && autoMatchPoints.length >= 2 && autoMatchStrength01 > 0.001) {
    const autoLut = buildCurveLut1D(autoMatchPoints);
    const s = Math.min(1, Math.max(0, autoMatchStrength01));
    rgbLut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      const matched = x + (autoLut[i] - x) * s;
      rgbLut[i] = sampleLut(userRgbLut, matched);
    }
  }
  const rLut = buildCurveLut1D(curves.red);
  const gLut = buildCurveLut1D(curves.green);
  const bLut = buildCurveLut1D(curves.blue);
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const base = rgbLut[i];
    out[i * 4] = Math.round(sampleLut(rLut, base) * 255);
    out[i * 4 + 1] = Math.round(sampleLut(gLut, base) * 255);
    out[i * 4 + 2] = Math.round(sampleLut(bLut, base) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}
