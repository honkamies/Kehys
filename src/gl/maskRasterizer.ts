import type { MaskLayer } from '../types/edit';

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / Math.max(e1 - e0, 1e-6)));
  return t * t * (3 - 2 * t);
}

/**
 * Rasterizes all spatial components (Linear, Radial, Brush, AI PNG) of a MaskLayer
 * into a 512x512 RGBA8 canvas (alpha stored in R channel) for instant WebGL2 compositing.
 * Parametric components (Luminosity / ColorRange) are evaluated live in the WebGL2 shader.
 */
export function rasterizeSpatialMask(
  layer: MaskLayer,
  width: number,
  height: number,
  aiMaskImages: Map<string, HTMLImageElement>,
  aspect: number,
  baseSampleCanvas?: HTMLCanvasElement | null
): Uint8Array {
  const buf = new Float32Array(width * height);
  let hasSpatial = false;
  const hasParametric = layer.components.some(
    (c) =>
      c.shape.kind === 'lighting' ||
      c.shape.kind === 'luminosity' ||
      c.shape.kind === 'color_range'
  );

  // Offscreen canvas for fast AI mask resizing & brush stamping
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;
  const ctx = tempCanvas.getContext('2d', { willReadFrequently: true });

  for (const comp of layer.components) {
    if (
      comp.shape.kind === 'luminosity' ||
      comp.shape.kind === 'color_range' ||
      comp.shape.kind === 'lighting'
    ) {
      continue;
    }

    const compBuf = new Float32Array(width * height);

    if (comp.shape.kind === 'linear') {
      const { x0, y0, x1, y1 } = comp.shape;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len2 = Math.max(dx * dx + dy * dy, 1e-5);
      for (let y = 0; y < height; y++) {
        const ny = (y + 0.5) / height;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const nx = (x + 0.5) / width;
          const t = ((nx - x0) * dx + (ny - y0) * dy) / len2;
          compBuf[rowOff + x] = 1 - smoothstep(0, 1, t);
        }
      }
    } else if (comp.shape.kind === 'radial') {
      const { cx, cy, rx, ry, rotation, feather, invert } = comp.shape;
      const rad = (-rotation * Math.PI) / 180;
      const ca = Math.cos(rad);
      const sa = Math.sin(rad);
      const irx = 1 / Math.max(rx, 1e-4);
      const iry = 1 / Math.max(ry, 1e-4);
      const inner = Math.max(0, 1 - Math.min(1, Math.max(0.02, feather)));
      for (let y = 0; y < height; y++) {
        const ny = (y + 0.5) / height;
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const nx = (x + 0.5) / width;
          const dx = nx - cx;
          const dy = ny - cy;
          const rxp = (dx * ca - dy * sa) * irx;
          const ryp = (dx * sa + dy * ca) * iry;
          const dist = Math.hypot(rxp, ryp);
          let a = 1 - smoothstep(inner, 1, dist);
          if (invert) a = 1 - a;
          compBuf[rowOff + x] = a;
        }
      }
    } else if (comp.shape.kind === 'brush' && ctx) {
      ctx.clearRect(0, 0, width, height);
      const minDim = Math.min(width, height);
      const legacyEraseOnly =
        comp.op === 'add' &&
        hasParametric &&
        comp.shape.strokes.length > 0 &&
        comp.shape.strokes[0].erase;
      if (legacyEraseOnly) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        compBuf.fill(1);
      }
      let refData: Uint8ClampedArray | null = null;
      let refW = 0;
      let refH = 0;
      const needsAuto = comp.shape.strokes.some((s) => s.autoMask);
      if (needsAuto && baseSampleCanvas && baseSampleCanvas.width > 0 && baseSampleCanvas.height > 0) {
        const sctx = baseSampleCanvas.getContext('2d', { willReadFrequently: true });
        if (sctx) {
          refW = baseSampleCanvas.width;
          refH = baseSampleCanvas.height;
          refData = sctx.getImageData(0, 0, refW, refH).data;
        }
      }

      for (const stroke of comp.shape.strokes) {
        if (stroke.autoMask && refData && stroke.points.length > 0) {
          // Edge-aware Auto-Mask brush dabbing directly into compBuf
          const p0 = stroke.points[0];
          const sx0 = Math.min(refW - 1, Math.max(0, Math.round(p0.x * (refW - 1))));
          const sy0 = Math.min(refH - 1, Math.max(0, Math.round(p0.y * (refH - 1))));
          const ri0 = (sy0 * refW + sx0) * 4;
          const rr = refData[ri0] / 255;
          const rg = refData[ri0 + 1] / 255;
          const rb = refData[ri0 + 2] / 255;

          const r = Math.max(0.002, stroke.radius);
          const inner = r * (1 - Math.min(0.98, Math.max(0, stroke.feather)));
          const flow = Math.min(1, Math.max(0.05, stroke.flow));
          const rPx = Math.ceil(r * minDim);
          const minS = Math.min(aspect, 1);
          const maxS = Math.max(aspect, 1);

          for (const pt of stroke.points) {
            const cx = Math.floor(pt.x * width);
            const cy = Math.floor(pt.y * height);
            const y0 = Math.max(0, cy - rPx);
            const y1 = Math.min(height - 1, cy + rPx);
            const x0 = Math.max(0, cx - rPx);
            const x1 = Math.min(width - 1, cx + rPx);
            for (let y = y0; y <= y1; y++) {
              const ny = (y + 0.5) / height;
              const ry = Math.min(refH - 1, Math.max(0, Math.floor(ny * refH)));
              for (let x = x0; x <= x1; x++) {
                const nx = (x + 0.5) / width;
                const d = Math.hypot((nx - pt.x) * minS, (ny - pt.y) / maxS);
                if (d >= r) continue;
                const rx = Math.min(refW - 1, Math.max(0, Math.floor(nx * refW)));
                const pi = (ry * refW + rx) * 4;
                const cdist = Math.hypot(
                  refData[pi] / 255 - rr,
                  refData[pi + 1] / 255 - rg,
                  refData[pi + 2] / 255 - rb
                );
                const fall = (1 - smoothstep(inner, r, d)) * (1 - smoothstep(0.06, 0.24, cdist));
                if (fall <= 0.002) continue;
                const idx = y * width + x;
                if (stroke.erase) {
                  compBuf[idx] = Math.max(0, compBuf[idx] - fall * flow);
                } else {
                  compBuf[idx] = Math.min(1, compBuf[idx] + fall * flow * (1 - compBuf[idx]));
                }
              }
            }
          }
          continue;
        }

        const radPx = Math.max(2, stroke.radius * minDim);
        const innerR = radPx * (1 - Math.min(0.98, Math.max(0, stroke.feather)));
        ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';

        for (let i = 0; i < stroke.points.length; i++) {
          const p = stroke.points[i];
          const px = p.x * width;
          const py = p.y * height;
          const grad = ctx.createRadialGradient(px, py, innerR, px, py, radPx);
          grad.addColorStop(0, `rgba(255,255,255,${stroke.flow})`);
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.ellipse(px, py, radPx / Math.max(1, aspect), radPx * Math.min(1, aspect), 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      const imgData = ctx.getImageData(0, 0, width, height).data;
      for (let i = 0; i < width * height; i++) {
        // Combine normal strokes (in canvas) with any Auto-Mask strokes already accumulated in compBuf
        compBuf[i] = Math.min(1, compBuf[i] + imgData[i * 4 + 3] / 255);
      }
    } else if (comp.shape.kind === 'ai_mask' && ctx) {
      const img = aiMaskImages.get(comp.shape.maskId);
      if (img && img.complete && img.naturalWidth > 0) {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const imgData = ctx.getImageData(0, 0, width, height).data;
        for (let i = 0; i < width * height; i++) {
          compBuf[i] = imgData[i * 4] / 255;
        }
      }
    }

    if (!hasSpatial) {
      if (comp.op === 'subtract' && hasParametric) {
        // Subtracting from a pure Lighting / Luminosity / Color Range mask starts from 1.0!
        for (let i = 0; i < buf.length; i++) buf[i] = Math.max(0, 1 - compBuf[i]);
      } else {
        buf.set(compBuf);
      }
      hasSpatial = true;
    } else if (comp.op === 'add') {
      for (let i = 0; i < buf.length; i++) buf[i] = Math.min(1, buf[i] + compBuf[i]);
    } else if (comp.op === 'subtract') {
      for (let i = 0; i < buf.length; i++) buf[i] = Math.max(0, buf[i] - compBuf[i]);
    } else if (comp.op === 'intersect') {
      for (let i = 0; i < buf.length; i++) buf[i] = buf[i] * compBuf[i];
    }
  }

  const out = new Uint8Array(width * height);
  if (!hasSpatial) {
    // Pure parametric mask (Luminosity or Color Range) -> spatial base = 1.0
    out.fill(255);
  } else {
    for (let i = 0; i < buf.length; i++) {
      out[i] = Math.round(Math.min(1, Math.max(0, buf[i])) * 255);
    }
  }
  return out;
}
