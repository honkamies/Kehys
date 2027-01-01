import type { EditRecipe, HslBand, MaskLayer } from '../types/edit';
import type { BeforeAfterMode, HistogramData } from '../store/appStore';
import { buildCombinedCurveTextureData } from './curveLut';
import { rasterizeSpatialMask } from './maskRasterizer';

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 v_uv;
void main() {
  vec2 p = POS[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// Pass 1: Geometry + AI Denoise blend + Classical Denoise + Global Develop (WB, Tone, Curve, HSL, Grading)
const BASE_FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_image;
uniform sampler2D u_aiDenoise;
uniform sampler2D u_curveLut;
uniform vec2 u_texelSize;
uniform int u_hasAiDenoise;
uniform float u_aiDenoiseStrength;
uniform int u_bypassAll;

// Crop & Transform
uniform vec4 u_cropRect;   // x, y, w, h
uniform float u_straightenRad;
uniform int u_rotate90;
uniform int u_flipH;
uniform int u_flipV;
uniform vec2 u_perspective;
uniform float u_aspect;
uniform float u_lensDistortion;
uniform float u_caRedCyan;
uniform float u_caBlueYellow;

// Classic / Spot Healing (up to 32 non-destructive patches in source image coordinates)
uniform int u_healCount;
uniform vec4 u_healDstSrc[32];    // dstX, dstY, srcX, srcY
uniform vec2 u_healRadFeather[32]; // radius, feather

// Classical Denoise
uniform float u_denoiseLuma;
uniform float u_denoiseColor;

// Tone & Color
uniform float u_temp;
uniform float u_tint;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_whites;
uniform float u_blacks;
uniform float u_brilliance;
uniform float u_dehaze;
uniform float u_vibrance;
uniform float u_saturation;

// 8-band HSL (packed: .x=h, .y=s, .z=l)
uniform vec3 u_hsl[8];
uniform int u_hasHsl;

// 3-Way Color Grading
uniform vec4 u_gradeSh;  // r, g, b, lum
uniform vec4 u_gradeMid;
uniform vec4 u_gradeHi;
uniform float u_gradeBal;

vec3 rgb2hsl(vec3 c) {
  float mx = max(max(c.r, c.g), c.b);
  float mn = min(min(c.r, c.g), c.b);
  float l = 0.5 * (mx + mn);
  float d = mx - mn;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / max(2.0 - mx - mn, 1e-5) : d / max(mx + mn, 1e-5);
  float h;
  if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
  else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return vec3(fract(h / 6.0), clamp(s, 0.0, 1.0), clamp(l, 0.0, 1.0));
}

float hue2rgb(float p, float q, float t) {
  t = fract(t);
  if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
  return p;
}

vec3 hsl2rgb(vec3 hsl) {
  if (hsl.y < 1e-5) return vec3(hsl.z);
  float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
  float p = 2.0 * hsl.z - q;
  return vec3(
    hue2rgb(p, q, hsl.x + 1.0/3.0),
    hue2rgb(p, q, hsl.x),
    hue2rgb(p, q, hsl.x - 1.0/3.0)
  );
}

vec2 transformUV(vec2 uv) {
  // v_uv has (0,0) at bottom-left; image coords have y=0 at top
  vec2 imgUv = vec2(uv.x, 1.0 - uv.y);
  vec2 n = vec2(u_cropRect.x + imgUv.x * u_cropRect.z, u_cropRect.y + imgUv.y * u_cropRect.w);

  vec2 c = n - 0.5;
  float denom = max(0.2, 1.0 + c.y * u_perspective.x + c.x * u_perspective.y);
  c /= denom;

  float ca = cos(-u_straightenRad);
  float sa = sin(-u_straightenRad);
  float ua = c.x * u_aspect;
  vec2 rot = vec2((ua * ca - c.y * sa) / u_aspect, ua * sa + c.y * ca);
  vec2 s = rot + 0.5;

  if (u_flipH == 1) s.x = 1.0 - s.x;
  if (u_flipV == 1) s.y = 1.0 - s.y;

  vec2 f = s;
  if (u_rotate90 == 90) f = vec2(s.y, 1.0 - s.x);
  else if (u_rotate90 == 180) f = vec2(1.0 - s.x, 1.0 - s.y);
  else if (u_rotate90 == 270) f = vec2(1.0 - s.y, s.x);

  // Radial lens distortion correction (barrel / pincushion)
  if (abs(u_lensDistortion) > 0.0001) {
    vec2 d = f - 0.5;
    float r2 = dot(d, d);
    f = 0.5 + d * (1.0 + u_lensDistortion * r2);
  }

  return f;
}

vec3 sampleSource(vec2 uv) {
  vec3 c;
  if (abs(u_caRedCyan) > 0.00001 || abs(u_caBlueYellow) > 0.00001) {
    vec2 d = uv - 0.5;
    vec2 ruv = clamp(0.5 + d * (1.0 + u_caRedCyan), 0.0, 1.0);
    vec2 buv = clamp(0.5 + d * (1.0 + u_caBlueYellow), 0.0, 1.0);
    c = vec3(texture(u_image, ruv).r, texture(u_image, uv).g, texture(u_image, buv).b);
  } else {
    c = texture(u_image, uv).rgb;
  }
  if (u_hasAiDenoise == 1 && u_aiDenoiseStrength > 0.005) {
    vec3 dn = texture(u_aiDenoise, uv).rgb;
    c = mix(c, dn, u_aiDenoiseStrength);
  }
  return c;
}

vec3 applyHealSpots(vec2 suv, vec3 col) {
  if (u_healCount <= 0) return col;
  float minScale = min(u_aspect, 1.0);
  float maxScale = max(u_aspect, 1.0);
  for (int i = 0; i < 32; i++) {
    if (i >= u_healCount) break;
    vec4 ds = u_healDstSrc[i];
    vec2 rf = u_healRadFeather[i];
    float r = clamp(rf.x, 0.002, 0.18);
    float feather = clamp(rf.y, 0.05, 1.0);
    float inner = r * (1.0 - feather);
    vec2 delta = suv - ds.xy;
    float d = length(vec2(delta.x * minScale, delta.y / maxScale));
    if (d < r) {
      float a = 1.0 - smoothstep(inner, r, d);
      vec2 sampleUv = clamp(ds.zw + delta, vec2(0.0), vec2(1.0));
      vec3 patchCol = sampleSource(sampleUv);
      col = mix(col, patchCol, a);
    }
  }
  return col;
}

void main() {
  vec2 suv = transformUV(v_uv);
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    outColor = vec4(0.08, 0.08, 0.08, 1.0);
    return;
  }

  // True untouched original for Before/After & Split Compare (bypasses AI Denoise + all edits!)
  if (u_bypassAll == 1) {
    outColor = vec4(texture(u_image, suv).rgb, 1.0);
    return;
  }

  vec3 col = sampleSource(suv);
  col = applyHealSpots(suv, col);

  // Fast GPU bilateral Luma & Chroma Denoise
  if (u_denoiseLuma > 0.01 || u_denoiseColor > 0.01) {
    vec3 center = col;
    float cy = dot(center, vec3(0.299, 0.587, 0.114));
    vec3 sumL = vec3(0.0);
    float wL = 0.0;
    vec3 sumC = vec3(0.0);
    float wC = 0.0;
    float sr = 0.03 + u_denoiseLuma * 0.12;
    float srC = 0.08 + u_denoiseColor * 0.16;

    for (int dy = -2; dy <= 2; dy++) {
      for (int dx = -2; dx <= 2; dx++) {
        vec3 s = sampleSource(suv + vec2(float(dx), float(dy)) * u_texelSize * 1.4);
        float sy = dot(s, vec3(0.299, 0.587, 0.114));
        float d = sy - cy;
        float sp = exp(-float(dx*dx + dy*dy) * 0.18);
        float wl = sp * exp(-(d*d) / (2.0 * sr * sr));
        float wc = sp * exp(-(d*d) / (2.0 * srC * srC));
        sumL += s * wl; wL += wl;
        sumC += s * wc; wC += wc;
      }
    }
    vec3 filtL = sumL / max(wL, 1e-5);
    vec3 filtC = sumC / max(wC, 1e-5);
    float yFinal = mix(cy, dot(filtL, vec3(0.299, 0.587, 0.114)), u_denoiseLuma);
    vec3 chromaBase = mix(center, filtC, u_denoiseColor);
    float cBaseY = dot(chromaBase, vec3(0.299, 0.587, 0.114));
    col = clamp(chromaBase + (yFinal - cBaseY), 0.0, 1.0);
  }

  // White Balance
  col.r *= 1.0 + u_temp + u_tint * 0.35;
  col.g *= 1.0 - u_tint * 0.55;
  col.b *= 1.0 - u_temp + u_tint * 0.35;

  // Exposure
  col *= exp2(u_exposure);

  // Brilliance AI (+40% headroom)
  if (u_brilliance > 0.001) {
    float l0 = clamp(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float lift = u_brilliance * 0.39 * pow(1.0 - l0, 2.0);
    float hiGuard = u_brilliance * 0.17 * pow(l0, 3.0);
    col = (col + lift - hiGuard) * (1.0 + u_brilliance * 0.11);
  }

  // Highlights / Shadows / Whites / Blacks (+40% headroom)
  float lum = clamp(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  float sw = pow(1.0 - lum, 2.0);
  float hw = lum * lum;
  float bw = pow(1.0 - lum, 4.0);
  float ww = pow(lum, 3.0);
  float toneDelta = u_shadows * 0.73 * sw + u_highlights * 0.67 * hw + u_blacks * 0.39 * bw + u_whites * 0.42 * ww;
  col += toneDelta;

  // Dehaze (+40% headroom)
  if (abs(u_dehaze) > 0.001) {
    float dh = u_dehaze * 0.53;
    col = (col - dh * 0.22) * (1.0 + dh * 0.45);
  }

  // Contrast (+40% headroom)
  col = (col - 0.5) * (1.0 + u_contrast * 1.19) + 0.5;
  col = clamp(col, 0.0, 1.0);

  // Tone Curve LUT
  col.r = texture(u_curveLut, vec2(col.r, 0.5)).r;
  col.g = texture(u_curveLut, vec2(col.g, 0.5)).g;
  col.b = texture(u_curveLut, vec2(col.b, 0.5)).b;

  // Vibrance & Saturation (+40% headroom)
  float l2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float curSat = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
  float vibBoost = (u_vibrance * 1.4 + u_brilliance * 0.31) * max(0.0, 1.0 - curSat);
  float satAdj = u_saturation >= 0.0 ? u_saturation * 1.4 : u_saturation;
  float totSat = max(0.0, 1.0 + satAdj + vibBoost);
  col = mix(vec3(l2), col, totSat);

  // 8-band HSL Selective Color
  if (u_hasHsl == 1) {
    const float CENTERS[8] = float[8](
      0.0/360.0, 30.0/360.0, 60.0/360.0, 120.0/360.0,
      180.0/360.0, 240.0/360.0, 285.0/360.0, 325.0/360.0
    );
    vec3 hsl = rgb2hsl(clamp(col, 0.0, 1.0));
    float dh = 0.0; float ds = 0.0; float dl = 0.0;
    for (int i = 0; i < 8; i++) {
      float d = abs(hsl.x - CENTERS[i]);
      if (d > 0.5) d = 1.0 - d;
      float wt = max(0.0, 1.0 - d / 0.11);
      if (wt > 0.0) {
        float w2 = wt * wt * (3.0 - 2.0 * wt);
        dh += u_hsl[i].x * 0.11 * w2;
        ds += (u_hsl[i].y >= 0.0 ? u_hsl[i].y * 1.4 : u_hsl[i].y) * w2;
        dl += u_hsl[i].z * 0.49 * w2;
      }
    }
    hsl.x = fract(hsl.x + dh);
    hsl.y = clamp(hsl.y * (1.0 + ds), 0.0, 1.0);
    hsl.z = clamp(hsl.z + dl * sqrt(hsl.y), 0.0, 1.0);
    col = hsl2rgb(hsl);
  }

  // 3-Way Color Grading
  float lg = clamp(dot(col, vec3(0.2126, 0.7152, 0.0722)) + u_gradeBal, 0.0, 1.0);
  float wSh = pow(1.0 - lg, 2.0);
  float wHi = lg * lg;
  float wMid = max(0.0, 1.0 - abs(lg - 0.5) * 2.0);
  float lShift = u_gradeSh.a * wSh + u_gradeMid.a * wMid + u_gradeHi.a * wHi;
  col += u_gradeSh.rgb * wSh + u_gradeMid.rgb * wMid + u_gradeHi.rgb * wHi + lShift;

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// Pass 2: Local Adjustment Mask Layer Pass (ping-pong per enabled mask layer)
const MASK_FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_prev;
uniform sampler2D u_spatialMask;
uniform sampler2D u_image;
uniform sampler2D u_aiDenoise;
uniform int u_hasAiDenoise;
uniform vec2 u_texelSize;

uniform int u_invert;
uniform float u_opacity;
uniform int u_showOverlay;

// Source-space geometry uniforms so masks never drift under crop/rotate/straighten
uniform vec4 u_cropRect;
uniform float u_straightenRad;
uniform int u_rotate90;
uniform int u_flipH;
uniform int u_flipV;
uniform vec2 u_perspective;
uniform float u_aspect;
uniform float u_lensDistortion;
uniform float u_caRedCyan;
uniform float u_caBlueYellow;

// Optional parametric luminosity range
uniform int u_hasLumRange;
uniform vec3 u_lumParams; // min, max, feather

// Optional parametric color range
uniform int u_hasColorRange;
uniform vec4 u_colorParams; // targetHue(0..1), hueRange(0..1), satMin, feather

// Optional directional Lighting Mask (multi-scale contour normals + wrap Lambertian + spatial pool)
uniform int u_hasLighting;
uniform vec4 u_lightPosParams; // lx, ly, spread(0..1), ambient(0..1)
uniform vec2 u_lightSoftEdge;  // softness(0..1), edge(-1..1)

// Local Adjustments
uniform float u_exposure;
uniform float u_contrast;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_temp;
uniform float u_tint;
uniform float u_saturation;
uniform float u_clarity;
uniform float u_dehaze;
uniform float u_sharpness;
uniform float u_denoise;

vec3 rgb2hsl(vec3 c) {
  float mx = max(max(c.r, c.g), c.b);
  float mn = min(min(c.r, c.g), c.b);
  float l = 0.5 * (mx + mn);
  float d = mx - mn;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / max(2.0 - mx - mn, 1e-5) : d / max(mx + mn, 1e-5);
  float h;
  if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
  else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return vec3(fract(h / 6.0), clamp(s, 0.0, 1.0), clamp(l, 0.0, 1.0));
}

vec2 transformMaskUV(vec2 uv) {
  vec2 imgUv = vec2(uv.x, 1.0 - uv.y);
  vec2 n = vec2(u_cropRect.x + imgUv.x * u_cropRect.z, u_cropRect.y + imgUv.y * u_cropRect.w);
  vec2 c = n - 0.5;
  float denom = max(0.2, 1.0 + c.y * u_perspective.x + c.x * u_perspective.y);
  c /= denom;
  float ca = cos(-u_straightenRad);
  float sa = sin(-u_straightenRad);
  float ua = c.x * u_aspect;
  vec2 rot = vec2((ua * ca - c.y * sa) / u_aspect, ua * sa + c.y * ca);
  vec2 s = rot + 0.5;
  if (u_flipH == 1) s.x = 1.0 - s.x;
  if (u_flipV == 1) s.y = 1.0 - s.y;
  vec2 f = s;
  if (u_rotate90 == 90) f = vec2(s.y, 1.0 - s.x);
  else if (u_rotate90 == 180) f = vec2(1.0 - s.x, 1.0 - s.y);
  else if (u_rotate90 == 270) f = vec2(1.0 - s.y, s.x);
  return f;
}

void main() {
  vec3 base = texture(u_prev, v_uv).rgb;
  // Transform viewport UV -> source image UV so masks stay locked under crop/rotate/straighten
  vec2 muv = transformMaskUV(v_uv);
  float alpha = (muv.x < 0.0 || muv.x > 1.0 || muv.y < 0.0 || muv.y > 1.0)
    ? 0.0
    : texture(u_spatialMask, muv).r;

  if (u_hasLumRange == 1) {
    float lum = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float f = max(0.01, u_lumParams.z);
    float lo = smoothstep(u_lumParams.x - f, u_lumParams.x, lum);
    float hi = 1.0 - smoothstep(u_lumParams.y, u_lumParams.y + f, lum);
    alpha *= clamp(lo * hi, 0.0, 1.0);
  }

  if (u_hasColorRange == 1) {
    vec3 hsl = rgb2hsl(base);
    float dh = abs(hsl.x - u_colorParams.x);
    if (dh > 0.5) dh = 1.0 - dh;
    float hr = max(0.01, u_colorParams.y);
    float ft = max(0.05, u_colorParams.w) * hr;
    float hw = 1.0 - smoothstep(hr - ft, hr + ft, dh);
    float sw = smoothstep(u_colorParams.z - 0.08, u_colorParams.z + 0.08, hsl.y);
    alpha *= clamp(hw * sw, 0.0, 1.0);
  }

  if (u_hasLighting == 1 && muv.x >= 0.0 && muv.x <= 1.0 && muv.y >= 0.0 && muv.y <= 1.0) {
    vec2 lpos = u_lightPosParams.xy;
    float spread = clamp(u_lightPosParams.z, 0.0, 1.0);
    float ambient = clamp(u_lightPosParams.w, 0.0, 1.0);
    float softness = clamp(u_lightSoftEdge.x, 0.0, 1.0);
    float edge = clamp(u_lightSoftEdge.y, -1.0, 1.0);

    // Multi-scale contour luminance gradient on untouched source image
    float lumC = 0.0;
    vec2 grad = vec2(0.0);
    const float RADS[3] = float[3](0.003, 0.012, 0.035);
    const float WTS[3]  = float[3](0.20, 0.35, 0.45);
    for (int i = 0; i < 3; i++) {
      float r = RADS[i];
      float lR = dot(texture(u_image, clamp(muv + vec2(r, 0.0), 0.0, 1.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
      float lL = dot(texture(u_image, clamp(muv - vec2(r, 0.0), 0.0, 1.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
      float lD = dot(texture(u_image, clamp(muv + vec2(0.0, r), 0.0, 1.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
      float lU = dot(texture(u_image, clamp(muv - vec2(0.0, r), 0.0, 1.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
      grad += vec2(lR - lL, lD - lU) * WTS[i];
      if (i == 1) lumC = 0.25 * (lR + lL + lD + lU);
    }
    float relief = 6.0 + edge * 5.0;
    vec3 N = normalize(vec3(-grad.x * relief, -grad.y * relief, 1.0));

    vec2 lv = lpos - vec2(0.5);
    float ldist = length(lv);
    float lz = mix(0.92, 0.22, clamp(ldist * 1.4, 0.0, 1.0));
    vec3 L = normalize(vec3(lv.x * 1.6, lv.y * 1.6, lz));

    float wrap = 0.05 + spread * 0.95;
    float ndotl = clamp((dot(N, L) + wrap) / (1.0 + wrap), 0.0, 1.0);

    // Gentle directional pool from light pin position
    float beamR = 0.45 + spread * 1.35;
    float sp = clamp(1.0 - length(muv - lpos) / beamR, 0.0, 1.0);
    sp = pow(sp, mix(2.2, 0.65, softness));

    float lit = mix(ndotl, ndotl * (0.35 + 0.65 * sp), 0.72);
    // Subtle luminance convexity helps highlights catch directional light naturally
    float curL = dot(texture(u_image, muv).rgb, vec3(0.2126, 0.7152, 0.0722));
    lit = clamp(lit + (curL - lumC) * (0.35 + edge * 0.25), 0.0, 1.0);

    float softLo = mix(0.28, 0.0, softness);
    float softHi = mix(0.62, 1.0, softness);
    float val = smoothstep(softLo, max(softLo + 0.02, softHi), lit);
    val = clamp(val + edge * 0.25 * (ndotl - 0.5), 0.0, 1.0);
    float lightAlpha = clamp(ambient + (1.0 - ambient) * val, 0.0, 1.0);
    alpha *= lightAlpha;
  }

  if (u_invert == 1) alpha = 1.0 - alpha;
  alpha = clamp(alpha * u_opacity, 0.0, 1.0);

  vec3 col = base;
  if (alpha > 0.001) {
    // Per-mask AI Denoise (blends toward SCUNet texture using one shared pass — Subject & Background can differ!)
    if (u_denoise > 0.005) {
      if (u_hasAiDenoise == 1) {
        vec3 srcRaw = texture(u_image, muv).rgb;
        vec3 srcDn = texture(u_aiDenoise, muv).rgb;
        col = clamp(col + (srcDn - srcRaw) * u_denoise, 0.0, 1.0);
      } else {
        float cLum = dot(col, vec3(0.299, 0.587, 0.114));
        vec3 sumD = vec3(0.0);
        float wD = 0.0;
        float srD = 0.04 + u_denoise * 0.14;
        for (int dy = -2; dy <= 2; dy++) {
          for (int dx = -2; dx <= 2; dx++) {
            vec3 s = texture(u_prev, v_uv + vec2(float(dx), float(dy)) * u_texelSize * 1.4).rgb;
            float diff = dot(s, vec3(0.299, 0.587, 0.114)) - cLum;
            float wt = exp(-float(dx * dx + dy * dy) * 0.18) * exp(-(diff * diff) / (2.0 * srD * srD));
            sumD += s * wt;
            wD += wt;
          }
        }
        col = mix(col, sumD / max(wD, 1e-5), u_denoise);
      }
    }

    col.r *= 1.0 + u_temp * 0.35 + u_tint * 0.11;
    col.g *= 1.0 - u_tint * 0.17;
    col.b *= 1.0 - u_temp * 0.35 + u_tint * 0.11;

    col *= exp2(u_exposure);

    float lum = clamp(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    col += u_shadows * 0.77 * pow(1.0 - lum, 2.0);
    col += u_highlights * 0.63 * lum * lum;

    if (abs(u_dehaze) > 0.001) {
      float dh = u_dehaze * 0.49;
      col = (col - dh * 0.25) * (1.0 + dh * 0.45);
    }

    col = (col - 0.5) * (1.0 + u_contrast * 1.19) + 0.5;

    if (abs(u_clarity) > 0.005 || abs(u_sharpness) > 0.005) {
      vec3 blur = (
        texture(u_prev, v_uv + vec2(u_texelSize.x, 0.0) * 3.0).rgb +
        texture(u_prev, v_uv - vec2(u_texelSize.x, 0.0) * 3.0).rgb +
        texture(u_prev, v_uv + vec2(0.0, u_texelSize.y) * 3.0).rgb +
        texture(u_prev, v_uv - vec2(0.0, u_texelSize.y) * 3.0).rgb
      ) * 0.25;
      col += (base - blur) * (u_clarity * 0.7 + u_sharpness * 0.7);
    }

    float l2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float lSat = u_saturation >= 0.0 ? u_saturation * 1.4 : u_saturation;
    col = mix(vec3(l2), col, max(0.0, 1.0 + lSat));
    col = mix(base, clamp(col, 0.0, 1.0), alpha);
  }

  if (u_showOverlay == 1 && alpha > 0.01) {
    col = mix(col, vec3(0.95, 0.14, 0.22), alpha * 0.52);
  }

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

// Pass 3: Spatial Effects (Clarity, Dynamic Contrast, Glow, B&W, Vignette, Grain, Sharpen) + Before/After + Clipping
const FINISH_FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_edited;
uniform sampler2D u_original;
uniform vec2 u_texelSize;

uniform float u_localContrast; // clarity + dynamicContrast + texture
uniform float u_glowAmount;
uniform float u_glowRadius;
uniform int u_bw;
uniform float u_vigAmount;
uniform float u_vigMid;
uniform float u_vigRound;
uniform float u_vigFeather;
uniform float u_grainAmount;
uniform float u_grainSize;
uniform float u_grainRough;
uniform float u_outAspect;
uniform float u_sharpenAmount;
uniform float u_sharpenRadius;
uniform float u_sharpenMasking;

uniform int u_beforeAfterMode; // 0=off, 1=toggle(before), 2=split
uniform float u_splitPos;
uniform int u_showClipping;
uniform int u_softProof; // 0=off, 1=matte paper gamut simulation
uniform int u_focusPeaking; // 0=off, 1=Sobel optical focus peaking overlay

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 sampleBlur(sampler2D tex, vec2 uv, float rad) {
  vec2 o = u_texelSize * rad;
  vec3 s = texture(tex, uv).rgb * 0.20;
  s += texture(tex, uv + vec2(o.x, 0.0)).rgb * 0.12;
  s += texture(tex, uv - vec2(o.x, 0.0)).rgb * 0.12;
  s += texture(tex, uv + vec2(0.0, o.y)).rgb * 0.12;
  s += texture(tex, uv - vec2(0.0, o.y)).rgb * 0.12;
  s += texture(tex, uv + vec2(o.x, o.y) * 0.85).rgb * 0.08;
  s += texture(tex, uv + vec2(-o.x, o.y) * 0.85).rgb * 0.08;
  s += texture(tex, uv + vec2(o.x, -o.y) * 0.85).rgb * 0.08;
  s += texture(tex, uv + vec2(-o.x, -o.y) * 0.85).rgb * 0.08;
  return s;
}

void main() {
  if (u_beforeAfterMode == 1 || (u_beforeAfterMode == 2 && v_uv.x < u_splitPos)) {
    vec3 orig = texture(u_original, v_uv).rgb;
    outColor = vec4(orig, 1.0);
    return;
  }

  vec3 col = texture(u_edited, v_uv).rgb;

  // Clarity / Texture / Dynamic Contrast (+40% headroom)
  if (abs(u_localContrast) > 0.005) {
    vec3 blur = sampleBlur(u_edited, v_uv, 6.0);
    col = clamp(col + (col - blur) * u_localContrast * 0.80, 0.0, 1.0);
  }

  // Orton Glow (+40% headroom)
  if (u_glowAmount > 0.005) {
    vec3 g = sampleBlur(u_edited, v_uv, 4.0 + u_glowRadius * 14.0);
    vec3 screen = 1.0 - (1.0 - col) * (1.0 - g);
    col = mix(col, screen, u_glowAmount * 0.91);
  }

  // Edge-Masked Unsharp Mask Sharpening (+40% headroom)
  if (u_sharpenAmount > 0.005) {
    vec3 blur = sampleBlur(u_edited, v_uv, u_sharpenRadius * 1.35);
    vec3 diff = col - blur;
    float edge = (abs(diff.r) + abs(diff.g) + abs(diff.b)) * 0.3333;
    float thresh = u_sharpenMasking * 0.08;
    float m = thresh > 1e-4 ? smoothstep(thresh * 0.5, thresh * 2.0, edge) : 1.0;
    col = clamp(col + diff * u_sharpenAmount * 1.61 * m, 0.0, 1.0);
  }

  // B&W Conversion
  if (u_bw == 1) {
    float l = dot(col, vec3(0.25, 0.62, 0.13));
    col = vec3(l);
  }

  // Vignette (with Roundness parity to Rust pipeline, +40% headroom)
  if (abs(u_vigAmount) > 0.005) {
    float pExp = 2.0 + max(0.0, -u_vigRound) * 3.0;
    float aScale = pow(max(0.1, u_outAspect), max(0.0, u_vigRound) * 0.5);
    vec2 d = (v_uv - 0.5) * 2.0;
    d.x *= aScale;
    float dist = pow(pow(abs(d.x), pExp) + pow(abs(d.y), pExp), 1.0 / pExp);
    float e0 = u_vigMid * 0.9;
    float e1 = e0 + max(0.08, u_vigFeather) * 0.95;
    float v = smoothstep(e0, e1, dist);
    col *= max(0.0, 1.0 + u_vigAmount * v * 1.19);
  }

  // Film Grain (with Size & Roughness parity to Rust pipeline, +40% headroom)
  if (u_grainAmount > 0.002) {
    float scale = mix(1.0, 0.35, u_grainSize);
    float rough = 0.5 + clamp(u_grainRough, 0.0, 1.0) * 1.1;
    float n = (hash12(floor(gl_FragCoord.xy * scale)) - 0.5) * 2.0;
    float shaped = sign(n) * pow(abs(n), max(0.2, 2.0 - min(rough, 1.8)));
    col += shaped * u_grainAmount * 0.20;
  }

  col = clamp(col, 0.0, 1.0);

  // Soft Proofing (Matte Paper White & Black Point Gamut Simulation)
  if (u_softProof == 1) {
    float maxCh = max(max(col.r, col.g), col.b);
    float minCh = min(min(col.r, col.g), col.b);
    float sat = maxCh - minCh;
    // Highlight out-of-gamut oversaturated tones softly & simulate matte paper D-max/paper-white
    col = col * 0.89 + vec3(0.045, 0.044, 0.041);
    col = mix(col, vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), 0.08);
    if (sat > 0.88 && maxCh > 0.82) {
      col = mix(col, vec3(0.2, 0.85, 0.95), 0.25);
    }
  }

  // Clipping Warning Overlay (J key)
  if (u_showClipping == 1) {
    if (col.r > 0.992 && col.g > 0.992 && col.b > 0.992) {
      col = vec3(1.0, 0.15, 0.15);
    } else if (col.r < 0.008 && col.g < 0.008 && col.b < 0.008) {
      col = vec3(0.15, 0.45, 1.0);
    }
  }

  // Real-time GPU Optical Focus Peaking (3x3 Sobel gradient on unedited u_original)
  if (u_focusPeaking == 1) {
    vec2 t = u_texelSize * 1.15;
    float tl = dot(texture(u_original, v_uv + vec2(-t.x, -t.y)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float tc = dot(texture(u_original, v_uv + vec2( 0.0, -t.y)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float tr = dot(texture(u_original, v_uv + vec2( t.x, -t.y)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float ml = dot(texture(u_original, v_uv + vec2(-t.x,  0.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float mr = dot(texture(u_original, v_uv + vec2( t.x,  0.0)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float bl = dot(texture(u_original, v_uv + vec2(-t.x,  t.y)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float bc = dot(texture(u_original, v_uv + vec2( 0.0,  t.y)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float br = dot(texture(u_original, v_uv + vec2( t.x,  t.y)).rgb, vec3(0.2126, 0.7152, 0.0722));
    float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    float mag = length(vec2(gx, gy));
    if (mag > 0.24) {
      float peak = smoothstep(0.24, 0.58, mag);
      col = mix(col * 0.65, vec3(0.18, 1.0, 0.42), clamp(peak * 1.15, 0.0, 0.95));
    }
  }

  outColor = vec4(col, 1.0);
}
`;

const HSL_ORDER: HslBand[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'aqua',
  'blue',
  'purple',
  'magenta',
];

function hslWheelTint(hueDeg: number, sat: number): [number, number, number] {
  const s = Math.min(1, Math.max(0, sat / 100)) * 0.49;
  const h = (((hueDeg / 360) % 1) + 1) % 1;
  const q = 1;
  const p = 0;
  const hr = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 0.5) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [(hr(h + 1 / 3) - 0.5) * s, (hr(h) - 0.5) * s, (hr(h - 1 / 3) - 0.5) * s];
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${info}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const prog = gl.createProgram()!;
  const v = compileShader(gl, gl.VERTEX_SHADER, vs);
  const f = compileShader(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    throw new Error(`Program link error: ${info}`);
  }
  gl.deleteShader(v);
  gl.deleteShader(f);
  return prog;
}

export class DevelopEngine {
  private gl: WebGL2RenderingContext;
  private baseProg: WebGLProgram;
  private maskProg: WebGLProgram;
  private finishProg: WebGLProgram;
  private vao: WebGLVertexArrayObject;

  private imageTex: WebGLTexture;
  private aiDenoiseTex: WebGLTexture;
  private curveTex: WebGLTexture;
  private maskTex: WebGLTexture;

  private fboOrig: WebGLFramebuffer;
  private texOrig: WebGLTexture;
  private fboPing: WebGLFramebuffer;
  private texPing: WebGLTexture;
  private fboPong: WebGLFramebuffer;
  private texPong: WebGLTexture;

  private fboHist: WebGLFramebuffer;
  private texHist: WebGLTexture;
  private histBuf = new Uint8Array(160 * 120 * 4);

  public imageWidth = 1;
  public imageHeight = 1;
  private fboW = 0;
  private fboH = 0;
  private hasImage = false;
  private hasAiDenoise = false;

  private aiMaskImages = new Map<string, HTMLImageElement>();
  private maskCache = new Map<string, Uint8Array>();

  // Performance caches: uniform locations, reusable typed arrays, and curve signature
  private baseLocs = new Map<string, WebGLUniformLocation | null>();
  private maskLocs = new Map<string, WebGLUniformLocation | null>();
  private finishLocs = new Map<string, WebGLUniformLocation | null>();
  private hslFlat = new Float32Array(24);
  private healDsFlat = new Float32Array(32 * 4);
  private healRfFlat = new Float32Array(32 * 2);
  private lastCurveSig = '';
  private autoMatchCurve: [number, number][] | null = null;
  private autoMatchCurveSig = '';
  private baseImgRef: HTMLImageElement | null = null;
  private sampleCanvas: HTMLCanvasElement | null = null;

  private getBaseLoc(name: string): WebGLUniformLocation | null {
    if (!this.baseLocs.has(name)) {
      this.baseLocs.set(name, this.gl.getUniformLocation(this.baseProg, name));
    }
    return this.baseLocs.get(name) ?? null;
  }

  private getMaskLoc(name: string): WebGLUniformLocation | null {
    if (!this.maskLocs.has(name)) {
      this.maskLocs.set(name, this.gl.getUniformLocation(this.maskProg, name));
    }
    return this.maskLocs.get(name) ?? null;
  }

  private getFinishLoc(name: string): WebGLUniformLocation | null {
    if (!this.finishLocs.has(name)) {
      this.finishLocs.set(name, this.gl.getUniformLocation(this.finishProg, name));
    }
    return this.finishLocs.get(name) ?? null;
  }

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 not supported');
    this.gl = gl;

    this.baseProg = createProgram(gl, VERT_SRC, BASE_FRAG_SRC);
    this.maskProg = createProgram(gl, VERT_SRC, MASK_FRAG_SRC);
    this.finishProg = createProgram(gl, VERT_SRC, FINISH_FRAG_SRC);
    this.vao = gl.createVertexArray()!;

    this.imageTex = this.makeTex();
    this.aiDenoiseTex = this.makeTex();
    this.curveTex = this.makeTex();
    this.maskTex = this.makeTex();

    this.texOrig = this.makeTex();
    this.fboOrig = gl.createFramebuffer()!;
    this.texPing = this.makeTex();
    this.fboPing = gl.createFramebuffer()!;
    this.texPong = this.makeTex();
    this.fboPong = gl.createFramebuffer()!;

    this.texHist = this.makeTex();
    this.fboHist = gl.createFramebuffer()!;
    this.initFbo(this.fboHist, this.texHist, 160, 120);
  }

  private makeTex(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }

  private initFbo(fbo: WebGLFramebuffer, tex: WebGLTexture, w: number, h: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private ensureFboSize(w: number, h: number) {
    if (this.fboW === w && this.fboH === h) return;
    this.fboW = w;
    this.fboH = h;
    this.initFbo(this.fboOrig, this.texOrig, w, h);
    this.initFbo(this.fboPing, this.texPing, w, h);
    this.initFbo(this.fboPong, this.texPong, w, h);
  }

  public setBaseImage(img: HTMLImageElement) {
    const gl = this.gl;
    this.baseImgRef = img;
    this.sampleCanvas = null;
    this.imageWidth = img.naturalWidth || 1;
    this.imageHeight = img.naturalHeight || 1;
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.hasImage = true;
    this.hasAiDenoise = false;
    this.autoMatchCurve = null;
    this.autoMatchCurveSig = '';
    this.lastCurveSig = '';
    this.aiMaskImages.clear();
    this.maskCache.clear();
  }

  public setAutoMatchCurve(points: [number, number][] | null) {
    this.autoMatchCurve = points && points.length >= 2 ? points : null;
    this.autoMatchCurveSig = this.autoMatchCurve ? JSON.stringify(this.autoMatchCurve) : '';
    this.lastCurveSig = '';
  }

  private ensureSampleCanvas(): CanvasRenderingContext2D | null {
    if (!this.baseImgRef) return null;
    if (!this.sampleCanvas) {
      const c = document.createElement('canvas');
      const maxDim = 256;
      const scale = Math.min(1, maxDim / Math.max(this.imageWidth, this.imageHeight));
      c.width = Math.max(16, Math.round(this.imageWidth * scale));
      c.height = Math.max(16, Math.round(this.imageHeight * scale));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(this.baseImgRef, 0, 0, c.width, c.height);
      this.sampleCanvas = c;
      return ctx;
    }
    return this.sampleCanvas.getContext('2d', { willReadFrequently: true });
  }

  /**
   * Sample average RGB (0..1) of the untouched source image around a normalized source UV (0..1).
   * Used by the White Balance Eyedropper (`W`).
   */
  public sampleSourceRgb(srcX: number, srcY: number, radiusPx = 2): [number, number, number] | null {
    const ctx = this.ensureSampleCanvas();
    const c = this.sampleCanvas;
    if (!ctx || !c) return null;
    const cx = Math.min(c.width - 1, Math.max(0, Math.round(srcX * (c.width - 1))));
    const cy = Math.min(c.height - 1, Math.max(0, Math.round(srcY * (c.height - 1))));
    const x0 = Math.max(0, cx - radiusPx);
    const y0 = Math.max(0, cy - radiusPx);
    const x1 = Math.min(c.width - 1, cx + radiusPx);
    const y1 = Math.min(c.height - 1, cy + radiusPx);
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const data = ctx.getImageData(x0, y0, w, h).data;
    let r = 0, g = 0, b = 0;
    const n = w * h;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i] / 255;
      g += data[i + 1] / 255;
      b += data[i + 2] / 255;
    }
    return [r / n, g / n, b / n];
  }

  /** Compute smart Auto Tone slider values directly from the untouched source image histogram. */
  public computeAutoTone(): Partial<EditRecipe> | null {
    const ctx = this.ensureSampleCanvas();
    const c = this.sampleCanvas;
    if (!ctx || !c) return null;
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const hist = new Uint32Array(256);
    const n = c.width * c.height;
    let satSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b));
      hist[l]++;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      satSum += (mx - mn) / 255;
    }
    const pct = (p: number) => {
      const target = n * p;
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) return i / 255;
      }
      return 1;
    };
    const p02 = pct(0.02);
    const p15 = pct(0.15);
    const p50 = pct(0.5);
    const p85 = pct(0.85);
    const p98 = pct(0.98);
    const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

    // Gentle exposure nudge toward balanced mid-grey (~0.46)
    const expRaw = p50 > 0.03 ? Math.log2(0.46 / Math.max(0.08, p50)) * 0.42 : 0.6;
    const exposure = +Math.min(1.6, Math.max(-1.4, expRaw)).toFixed(2);
    const highlights = clamp((0.88 - p98) * 140 - (p85 > 0.8 ? 22 : 0), -65, 35);
    const shadows = clamp((0.26 - p15) * 165, -20, 65);
    const whites = clamp((0.96 - p98) * 110, -35, 55);
    const blacks = clamp((0.05 - p02) * 120, -40, 20);
    const spread = p98 - p02;
    const contrast = clamp((0.78 - spread) * 65 + 6, -15, 35);
    const avgSat = satSum / Math.max(1, n);
    const vibrance = clamp((0.28 - avgSat) * 90 + 6, 0, 28);

    return { exposure, contrast, highlights, shadows, whites, blacks, vibrance };
  }

  /** Map a normalized viewport canvas coordinate (0..1) through current crop/rotate/flip to source image UV (0..1). */
  public mapViewportToSourceUv(
    vx: number,
    vy: number,
    recipe: EditRecipe,
    bypassCrop = false
  ): { x: number; y: number } {
    const rot = ((recipe.crop.rotate90 % 360) + 360) % 360;
    const rw = rot === 90 || rot === 270 ? this.imageHeight : this.imageWidth;
    const rh = rot === 90 || rot === 270 ? this.imageWidth : this.imageHeight;
    const aspect = rw / Math.max(1, rh);
    const cropX = bypassCrop ? 0 : recipe.crop.x;
    const cropY = bypassCrop ? 0 : recipe.crop.y;
    const cropW = bypassCrop ? 1 : recipe.crop.w;
    const cropH = bypassCrop ? 1 : recipe.crop.h;

    const nx = cropX + vx * cropW;
    const ny = cropY + vy * cropH;
    let cx = nx - 0.5;
    let cy = ny - 0.5;
    const pv = (recipe.crop.perspectiveV / 100) * 0.25;
    const ph = (recipe.crop.perspectiveH / 100) * 0.25;
    const denom = Math.max(0.2, 1 + cy * pv + cx * ph);
    cx /= denom;
    cy /= denom;

    const rad = (-recipe.crop.straighten * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    const ua = cx * aspect;
    let sx = (ua * ca - cy * sa) / aspect + 0.5;
    let sy = ua * sa + cy * ca + 0.5;

    if (recipe.crop.flipH) sx = 1 - sx;
    if (recipe.crop.flipV) sy = 1 - sy;

    if (rot === 90) return { x: sy, y: 1 - sx };
    if (rot === 180) return { x: 1 - sx, y: 1 - sy };
    if (rot === 270) return { x: 1 - sy, y: sx };
    return { x: sx, y: sy };
  }

  public setAiDenoiseImage(img: HTMLImageElement | null) {
    if (!img) {
      this.hasAiDenoise = false;
      return;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.aiDenoiseTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.hasAiDenoise = true;
  }

  public setAiMaskImage(maskId: string, img: HTMLImageElement) {
    this.aiMaskImages.set(maskId, img);
    this.maskCache.clear();
  }

  public invalidateMaskCache() {
    this.maskCache.clear();
  }

  public render(
    recipe: EditRecipe,
    opts: {
      activeMaskId: string | null;
      showMaskOverlay: boolean;
      showClipping: boolean;
      softProof?: boolean;
      focusPeaking?: boolean;
      beforeAfterMode: BeforeAfterMode;
      splitPos: number;
      bypassCrop?: boolean;
      computeHistogram?: boolean;
    }
  ): HistogramData | null {
    if (!this.hasImage) return null;
    const gl = this.gl;

    // Effective aspect considering 90-deg rotation & crop (show full frame when Crop Box is active)
    const rot = ((recipe.crop.rotate90 % 360) + 360) % 360;
    const rw = rot === 90 || rot === 270 ? this.imageHeight : this.imageWidth;
    const rh = rot === 90 || rot === 270 ? this.imageWidth : this.imageHeight;
    const cropX = opts.bypassCrop ? 0 : recipe.crop.x;
    const cropY = opts.bypassCrop ? 0 : recipe.crop.y;
    const cropW = opts.bypassCrop ? 1 : recipe.crop.w;
    const cropH = opts.bypassCrop ? 1 : recipe.crop.h;
    // Always keep cropped output high-res (long edge up to 1600-2048px) so cropped area zooms crisply to fill the viewport
    const rawW = Math.max(16, rw * Math.max(0.05, cropW));
    const rawH = Math.max(16, rh * Math.max(0.05, cropH));
    const longEdge = Math.max(rawW, rawH);
    const targetLong = Math.min(2048, Math.max(1400, longEdge));
    const scale = targetLong / longEdge;
    const outW = Math.max(64, Math.round(rawW * scale));
    const outH = Math.max(64, Math.round(rawH * scale));

    if (gl.canvas.width !== outW || gl.canvas.height !== outH) {
      gl.canvas.width = outW;
      gl.canvas.height = outH;
    }
    this.ensureFboSize(outW, outH);

    // Upload 256x1 Tone Curve LUT only when curve points or RAW Auto-Match settings actually changed
    const amEnabled = recipe.autoMatchEnabled !== false;
    const amStrength = amEnabled ? Math.min(1, Math.max(0, (recipe.autoMatchStrength ?? 85) / 100)) : 0;
    const curveSig = `${JSON.stringify(recipe.curves)}|${amEnabled ? amStrength.toFixed(3) : '0'}|${this.autoMatchCurveSig}`;
    if (curveSig !== this.lastCurveSig) {
      this.lastCurveSig = curveSig;
      const curveBytes = buildCombinedCurveTextureData(
        recipe.curves,
        this.autoMatchCurve,
        amStrength
      );
      gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveBytes);
    }

    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, outW, outH);

    // Helper to bind Base uniforms (using cached locations & reusable typed arrays)
    const drawBase = (targetFbo: WebGLFramebuffer, bypassAll: boolean) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.useProgram(this.baseProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
      gl.uniform1i(this.getBaseLoc('u_image'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.aiDenoiseTex);
      gl.uniform1i(this.getBaseLoc('u_aiDenoise'), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
      gl.uniform1i(this.getBaseLoc('u_curveLut'), 2);

      gl.uniform2f(this.getBaseLoc('u_texelSize'), 1 / outW, 1 / outH);
      gl.uniform1i(
        this.getBaseLoc('u_hasAiDenoise'),
        recipe.aiDenoiseEnabled && this.hasAiDenoise ? 1 : 0
      );
      gl.uniform1f(
        this.getBaseLoc('u_aiDenoiseStrength'),
        recipe.aiDenoiseStrength / 100
      );
      gl.uniform1i(this.getBaseLoc('u_bypassAll'), bypassAll ? 1 : 0);

      gl.uniform4f(this.getBaseLoc('u_cropRect'), cropX, cropY, cropW, cropH);
      gl.uniform1f(
        this.getBaseLoc('u_straightenRad'),
        (recipe.crop.straighten * Math.PI) / 180
      );
      gl.uniform1i(this.getBaseLoc('u_rotate90'), rot);
      gl.uniform1i(this.getBaseLoc('u_flipH'), recipe.crop.flipH ? 1 : 0);
      gl.uniform1i(this.getBaseLoc('u_flipV'), recipe.crop.flipV ? 1 : 0);
      gl.uniform2f(
        this.getBaseLoc('u_perspective'),
        (recipe.crop.perspectiveV / 100) * 0.25,
        (recipe.crop.perspectiveH / 100) * 0.25
      );
      gl.uniform1f(this.getBaseLoc('u_aspect'), rw / Math.max(1, rh));
      gl.uniform1f(this.getBaseLoc('u_lensDistortion'), (recipe.lensDistortion / 100) * 0.28);
      gl.uniform1f(this.getBaseLoc('u_caRedCyan'), (recipe.caRedCyan / 100) * 0.004);
      gl.uniform1f(this.getBaseLoc('u_caBlueYellow'), (recipe.caBlueYellow / 100) * 0.004);

      // Upload up to 32 Spot Healing patches in source coordinates
      const spots = recipe.healSpots ?? [];
      const healCount = Math.min(32, spots.length);
      gl.uniform1i(this.getBaseLoc('u_healCount'), healCount);
      if (healCount > 0) {
        for (let i = 0; i < healCount; i++) {
          const sp = spots[i];
          this.healDsFlat[i * 4] = sp.dstX;
          this.healDsFlat[i * 4 + 1] = sp.dstY;
          this.healDsFlat[i * 4 + 2] = sp.srcX;
          this.healDsFlat[i * 4 + 3] = sp.srcY;
          this.healRfFlat[i * 2] = sp.radius;
          this.healRfFlat[i * 2 + 1] = sp.feather;
        }
        gl.uniform4fv(this.getBaseLoc('u_healDstSrc'), this.healDsFlat);
        gl.uniform2fv(this.getBaseLoc('u_healRadFeather'), this.healRfFlat);
      }

      gl.uniform1f(this.getBaseLoc('u_denoiseLuma'), recipe.denoiseLuma / 100);
      gl.uniform1f(this.getBaseLoc('u_denoiseColor'), recipe.denoiseColor / 100);

      gl.uniform1f(this.getBaseLoc('u_temp'), (recipe.temperature / 100) * 0.39);
      gl.uniform1f(this.getBaseLoc('u_tint'), (recipe.tint / 100) * 0.31);
      gl.uniform1f(this.getBaseLoc('u_exposure'), recipe.exposure);
      gl.uniform1f(this.getBaseLoc('u_contrast'), recipe.contrast / 100);
      gl.uniform1f(this.getBaseLoc('u_highlights'), recipe.highlights / 100);
      gl.uniform1f(this.getBaseLoc('u_shadows'), recipe.shadows / 100);
      gl.uniform1f(this.getBaseLoc('u_whites'), recipe.whites / 100);
      gl.uniform1f(this.getBaseLoc('u_blacks'), recipe.blacks / 100);
      gl.uniform1f(this.getBaseLoc('u_brilliance'), recipe.brilliance / 100);
      gl.uniform1f(this.getBaseLoc('u_dehaze'), recipe.dehaze / 100);
      gl.uniform1f(this.getBaseLoc('u_vibrance'), recipe.vibrance / 100);
      gl.uniform1f(this.getBaseLoc('u_saturation'), recipe.saturation / 100);

      let hasHsl = false;
      for (let idx = 0; idx < HSL_ORDER.length; idx++) {
        const ch = recipe.hsl[HSL_ORDER[idx]] ?? { h: 0, s: 0, l: 0 };
        if (Math.abs(ch.h) > 0.1 || Math.abs(ch.s) > 0.1 || Math.abs(ch.l) > 0.1) hasHsl = true;
        this.hslFlat[idx * 3] = ch.h / 100;
        this.hslFlat[idx * 3 + 1] = ch.s / 100;
        this.hslFlat[idx * 3 + 2] = ch.l / 100;
      }
      gl.uniform3fv(this.getBaseLoc('u_hsl'), this.hslFlat);
      gl.uniform1i(this.getBaseLoc('u_hasHsl'), hasHsl ? 1 : 0);

      const shT = hslWheelTint(recipe.gradingShadows.hue, recipe.gradingShadows.sat);
      const midT = hslWheelTint(recipe.gradingMidtones.hue, recipe.gradingMidtones.sat);
      const hiT = hslWheelTint(recipe.gradingHighlights.hue, recipe.gradingHighlights.sat);
      gl.uniform4f(
        this.getBaseLoc('u_gradeSh'),
        shT[0],
        shT[1],
        shT[2],
        (recipe.gradingShadows.lum / 100) * 0.28
      );
      gl.uniform4f(
        this.getBaseLoc('u_gradeMid'),
        midT[0],
        midT[1],
        midT[2],
        (recipe.gradingMidtones.lum / 100) * 0.28
      );
      gl.uniform4f(
        this.getBaseLoc('u_gradeHi'),
        hiT[0],
        hiT[1],
        hiT[2],
        (recipe.gradingHighlights.lum / 100) * 0.28
      );
      gl.uniform1f(
        this.getBaseLoc('u_gradeBal'),
        (recipe.gradingBalance / 100) * 0.35
      );

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    // If before/after or optical focus peaking is active, render unedited reference into fboOrig
    if (opts.beforeAfterMode !== 'off' || opts.focusPeaking) {
      drawBase(this.fboOrig, true);
    }

    // Pass 1 -> fboPing
    drawBase(this.fboPing, false);

    // Pass 2: Ping-pong Local Mask Layers
    let readTex = this.texPing;
    let writeFbo = this.fboPong;
    let writeTex = this.texPong;

    const aspect = outW / Math.max(1, outH);
    for (const layer of recipe.masks) {
      if (!layer.enabled || layer.components.length === 0) continue;

      const isActiveOverlay = opts.showMaskOverlay && layer.id === opts.activeMaskId;
      // Rasterize spatial masks in source image aspect ratio so masks never drift under crop/rotate
      const srcAspect = this.imageWidth / Math.max(1, this.imageHeight);
      this.uploadLayerSpatialMask(layer, srcAspect);

      gl.bindFramebuffer(gl.FRAMEBUFFER, writeFbo);
      gl.useProgram(this.maskProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, readTex);
      gl.uniform1i(this.getMaskLoc('u_prev'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.uniform1i(this.getMaskLoc('u_spatialMask'), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
      gl.uniform1i(this.getMaskLoc('u_image'), 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.aiDenoiseTex);
      gl.uniform1i(this.getMaskLoc('u_aiDenoise'), 3);
      gl.uniform1i(this.getMaskLoc('u_hasAiDenoise'), this.hasAiDenoise ? 1 : 0);

      gl.uniform2f(this.getMaskLoc('u_texelSize'), 1 / outW, 1 / outH);
      gl.uniform1i(this.getMaskLoc('u_invert'), layer.invert ? 1 : 0);
      gl.uniform1f(this.getMaskLoc('u_opacity'), layer.opacity / 100);
      gl.uniform1i(this.getMaskLoc('u_showOverlay'), isActiveOverlay ? 1 : 0);

      // Source-space geometry uniforms
      gl.uniform4f(this.getMaskLoc('u_cropRect'), cropX, cropY, cropW, cropH);
      gl.uniform1f(
        this.getMaskLoc('u_straightenRad'),
        (recipe.crop.straighten * Math.PI) / 180
      );
      gl.uniform1i(this.getMaskLoc('u_rotate90'), rot);
      gl.uniform1i(this.getMaskLoc('u_flipH'), recipe.crop.flipH ? 1 : 0);
      gl.uniform1i(this.getMaskLoc('u_flipV'), recipe.crop.flipV ? 1 : 0);
      gl.uniform2f(
        this.getMaskLoc('u_perspective'),
        (recipe.crop.perspectiveV / 100) * 0.25,
        (recipe.crop.perspectiveH / 100) * 0.25
      );
      gl.uniform1f(this.getMaskLoc('u_aspect'), rw / Math.max(1, rh));

      // Check for parametric luminosity / color range components
      const lumComp = layer.components.find((c) => c.shape.kind === 'luminosity');
      if (lumComp && lumComp.shape.kind === 'luminosity') {
        gl.uniform1i(this.getMaskLoc('u_hasLumRange'), 1);
        gl.uniform3f(
          this.getMaskLoc('u_lumParams'),
          lumComp.shape.min,
          lumComp.shape.max,
          lumComp.shape.feather
        );
      } else {
        gl.uniform1i(this.getMaskLoc('u_hasLumRange'), 0);
      }

      const colComp = layer.components.find((c) => c.shape.kind === 'color_range');
      if (colComp && colComp.shape.kind === 'color_range') {
        gl.uniform1i(this.getMaskLoc('u_hasColorRange'), 1);
        gl.uniform4f(
          this.getMaskLoc('u_colorParams'),
          colComp.shape.targetHue / 360,
          colComp.shape.hueRange / 360,
          colComp.shape.satMin,
          colComp.shape.feather
        );
      } else {
        gl.uniform1i(this.getMaskLoc('u_hasColorRange'), 0);
      }

      const lightComp = layer.components.find((c) => c.shape.kind === 'lighting');
      if (lightComp && lightComp.shape.kind === 'lighting') {
        gl.uniform1i(this.getMaskLoc('u_hasLighting'), 1);
        gl.uniform4f(
          this.getMaskLoc('u_lightPosParams'),
          lightComp.shape.lx,
          lightComp.shape.ly,
          lightComp.shape.spread / 100,
          lightComp.shape.ambient / 100
        );
        gl.uniform2f(
          this.getMaskLoc('u_lightSoftEdge'),
          lightComp.shape.softness / 100,
          lightComp.shape.edge / 100
        );
      } else {
        gl.uniform1i(this.getMaskLoc('u_hasLighting'), 0);
      }

      const a = layer.adjustments;
      gl.uniform1f(this.getMaskLoc('u_exposure'), a.exposure);
      gl.uniform1f(this.getMaskLoc('u_contrast'), a.contrast / 100);
      gl.uniform1f(this.getMaskLoc('u_highlights'), a.highlights / 100);
      gl.uniform1f(this.getMaskLoc('u_shadows'), a.shadows / 100);
      gl.uniform1f(this.getMaskLoc('u_temp'), a.temperature / 100);
      gl.uniform1f(this.getMaskLoc('u_tint'), a.tint / 100);
      gl.uniform1f(this.getMaskLoc('u_saturation'), a.saturation / 100);
      gl.uniform1f(this.getMaskLoc('u_clarity'), a.clarity / 100);
      gl.uniform1f(this.getMaskLoc('u_dehaze'), a.dehaze / 100);
      gl.uniform1f(this.getMaskLoc('u_sharpness'), a.sharpness / 100);
      gl.uniform1f(this.getMaskLoc('u_denoise'), (a.denoise ?? 0) / 100);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Swap ping-pong
      const tmpTex = readTex;
      readTex = writeTex;
      writeTex = tmpTex;
      writeFbo = writeFbo === this.fboPong ? this.fboPing : this.fboPong;
    }

    // Pass 3: Finishing Effects & Display to Screen
    const drawFinish = (targetFbo: WebGLFramebuffer | null, vw: number, vh: number, ignoreModes: boolean) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.viewport(0, 0, vw, vh);
      gl.useProgram(this.finishProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, readTex);
      gl.uniform1i(this.getFinishLoc('u_edited'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.texOrig);
      gl.uniform1i(this.getFinishLoc('u_original'), 1);

      gl.uniform2f(this.getFinishLoc('u_texelSize'), 1 / outW, 1 / outH);
      gl.uniform1f(this.getFinishLoc('u_outAspect'), aspect);
      gl.uniform1f(
        this.getFinishLoc('u_localContrast'),
        (recipe.clarity + recipe.dynamicContrast * 0.8 + recipe.texture * 0.5) / 100
      );
      gl.uniform1f(this.getFinishLoc('u_glowAmount'), recipe.glowAmount / 100);
      gl.uniform1f(this.getFinishLoc('u_glowRadius'), recipe.glowRadius / 100);
      gl.uniform1i(this.getFinishLoc('u_bw'), recipe.bwEnabled ? 1 : 0);
      gl.uniform1f(this.getFinishLoc('u_vigAmount'), recipe.vignetteAmount / 100);
      gl.uniform1f(this.getFinishLoc('u_vigMid'), recipe.vignetteMidpoint / 100);
      gl.uniform1f(this.getFinishLoc('u_vigRound'), recipe.vignetteRoundness / 100);
      gl.uniform1f(this.getFinishLoc('u_vigFeather'), recipe.vignetteFeather / 100);
      gl.uniform1f(this.getFinishLoc('u_grainAmount'), recipe.grainAmount / 100);
      gl.uniform1f(this.getFinishLoc('u_grainSize'), recipe.grainSize / 100);
      gl.uniform1f(this.getFinishLoc('u_grainRough'), recipe.grainRoughness / 100);
      gl.uniform1f(this.getFinishLoc('u_sharpenAmount'), recipe.sharpenAmount / 100);
      gl.uniform1f(this.getFinishLoc('u_sharpenRadius'), recipe.sharpenRadius);
      gl.uniform1f(this.getFinishLoc('u_sharpenMasking'), recipe.sharpenMasking / 100);

      const baInt = ignoreModes
        ? 0
        : opts.beforeAfterMode === 'toggle'
          ? 1
          : opts.beforeAfterMode === 'split'
            ? 2
            : 0;
      gl.uniform1i(this.getFinishLoc('u_beforeAfterMode'), baInt);
      gl.uniform1f(this.getFinishLoc('u_splitPos'), opts.splitPos);
      gl.uniform1i(
        this.getFinishLoc('u_showClipping'),
        !ignoreModes && opts.showClipping ? 1 : 0
      );
      gl.uniform1i(
        this.getFinishLoc('u_softProof'),
        !ignoreModes && opts.softProof ? 1 : 0
      );
      gl.uniform1i(
        this.getFinishLoc('u_focusPeaking'),
        !ignoreModes && opts.focusPeaking ? 1 : 0
      );

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    drawFinish(null, outW, outH, false);

    if (opts.computeHistogram) {
      drawFinish(this.fboHist, 160, 120, true);
      gl.readPixels(0, 0, 160, 120, gl.RGBA, gl.UNSIGNED_BYTE, this.histBuf);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const r = new Uint32Array(256);
      const g = new Uint32Array(256);
      const b = new Uint32Array(256);
      const l = new Uint32Array(256);
      let shadowClipCount = 0;
      let hiClipCount = 0;
      const total = 160 * 120;
      for (let i = 0; i < total * 4; i += 4) {
        const rv = this.histBuf[i];
        const gv = this.histBuf[i + 1];
        const bv = this.histBuf[i + 2];
        const lv = Math.min(255, Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv));
        r[rv]++;
        g[gv]++;
        b[bv]++;
        l[lv]++;
        if (rv <= 2 && gv <= 2 && bv <= 2) shadowClipCount++;
        if (rv >= 253 && gv >= 253 && bv >= 253) hiClipCount++;
      }
      return {
        r,
        g,
        b,
        l,
        shadowClip: shadowClipCount > total * 0.004,
        highlightClip: hiClipCount > total * 0.004,
      };
    }

    return null;
  }

  private uploadLayerSpatialMask(layer: MaskLayer, aspect: number) {
    const gl = this.gl;
    const key = `${layer.id}:${JSON.stringify(layer.components)}`;
    let bytes = this.maskCache.get(key);
    const sz = 512;
    if (!bytes) {
      this.ensureSampleCanvas();
      bytes = rasterizeSpatialMask(layer, sz, sz, this.aiMaskImages, aspect, this.sampleCanvas);
      if (this.maskCache.size > 24) this.maskCache.clear();
      this.maskCache.set(key, bytes);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, sz, sz, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
  }

  public dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.baseProg);
    gl.deleteProgram(this.maskProg);
    gl.deleteProgram(this.finishProg);
    gl.deleteTexture(this.imageTex);
    gl.deleteTexture(this.aiDenoiseTex);
    gl.deleteTexture(this.curveTex);
    gl.deleteTexture(this.maskTex);
    gl.deleteTexture(this.texOrig);
    gl.deleteTexture(this.texPing);
    gl.deleteTexture(this.texPong);
    gl.deleteTexture(this.texHist);
    gl.deleteFramebuffer(this.fboOrig);
    gl.deleteFramebuffer(this.fboPing);
    gl.deleteFramebuffer(this.fboPong);
    gl.deleteFramebuffer(this.fboHist);
    gl.deleteVertexArray(this.vao);
  }
}
