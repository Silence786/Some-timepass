// WebGL2 GLSL ES 3.00 Shader Suite for Silent Motion Studio

export const BASE_VERT = `#version 300 es
precision highp float;
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const LAYER_VERT = `#version 300 es
precision highp float;
in vec2 aPos;
in vec2 aUv;
uniform vec2 uScale;
uniform vec2 uOffset;
uniform float uRotation;
uniform vec2 uAnchor;
uniform float uCanvasAspect;
uniform float uMediaAspect;
out vec2 vUv;
void main() {
  vUv = aUv;
  // Fit media into canvas aspect (contain)
  vec2 fit = vec2(1.0);
  if (uMediaAspect > uCanvasAspect) {
    fit.y = uCanvasAspect / max(0.001, uMediaAspect);
  } else {
    fit.x = uMediaAspect / max(0.001, uCanvasAspect);
  }
  vec2 p = aPos * fit;
  // Apply anchor offset in NDC
  vec2 anc = (uAnchor - 0.5) * 2.0 * fit;
  p -= anc;
  p *= uScale;
  // Rotate in aspect-corrected space
  p.x *= uCanvasAspect;
  float c = cos(uRotation);
  float s = sin(uRotation);
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  p.x /= uCanvasAspect;
  p += anc;
  p += uOffset * 2.0;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const PASSTHROUGH_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(uTex, vUv);
}
`;

export const LAYER_MASK_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uOpacity;
uniform int uMaskType; // 0=none,1=circle,2=rect,3=linear,4=radial,5=diamond,6=star,7=heart
uniform float uMaskFeather;
uniform float uMaskScale;
uniform vec2 uMaskCenter;
uniform int uMaskInvert;
uniform vec2 uVelocity;
in vec2 vUv;
out vec4 fragColor;

float sdStar5(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}

void main() {
  vec4 col;
  float velLen = length(uVelocity);
  if (velLen > 0.002) {
    vec4 acc = vec4(0.0);
    vec2 stepV = clamp(uVelocity, vec2(-0.08), vec2(0.08)) / 6.0;
    for (int i = -3; i <= 3; i++) {
      acc += texture(uTex, clamp(vUv + stepV * float(i), 0.0, 1.0));
    }
    col = acc / 7.0;
  } else {
    col = texture(uTex, vUv);
  }

  float maskVal = 1.0;
  if (uMaskType > 0) {
    vec2 p = (vUv - uMaskCenter) / max(0.05, uMaskScale);
    float f = max(0.005, uMaskFeather);
    if (uMaskType == 1) {
      float d = length(p) - 0.5;
      maskVal = 1.0 - smoothstep(-f, f, d);
    } else if (uMaskType == 2) {
      vec2 q = abs(p) - vec2(0.45);
      float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
      maskVal = 1.0 - smoothstep(-f, f, d);
    } else if (uMaskType == 3) {
      maskVal = smoothstep(-f, f, (vUv.y - uMaskCenter.y) / max(0.1, uMaskScale) + 0.5);
    } else if (uMaskType == 4) {
      maskVal = 1.0 - smoothstep(0.15, 0.5 + f, length(p));
    } else if (uMaskType == 5) {
      float d = (abs(p.x) + abs(p.y)) - 0.5;
      maskVal = 1.0 - smoothstep(-f, f, d);
    } else if (uMaskType == 6) {
      float d = sdStar5(vec2(p.x, -p.y), 0.45, 0.48);
      maskVal = 1.0 - smoothstep(-f, f, d);
    } else if (uMaskType == 7) {
      vec2 hp = vec2(p.x, -p.y + 0.12) * 1.3;
      float a = hp.x * hp.x + pow(hp.y - sqrt(abs(hp.x)) * 0.65, 2.0) - 0.32;
      maskVal = 1.0 - smoothstep(-f, f, a);
    }
    if (uMaskInvert == 1) maskVal = 1.0 - maskVal;
  }

  col.a *= uOpacity * clamp(maskVal, 0.0, 1.0);
  fragColor = col;
}
`;

export const COMPOSITE_BLEND_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uBaseTex;
uniform sampler2D uTopTex;
uniform int uBlendMode; // 0=normal,1=screen,2=multiply,3=overlay,4=add,5=difference
in vec2 vUv;
out vec4 fragColor;

float overlayCh(float b, float s) {
  return b < 0.5 ? (2.0 * b * s) : (1.0 - 2.0 * (1.0 - b) * (1.0 - s));
}

void main() {
  vec4 base = texture(uBaseTex, vUv);
  vec4 top = texture(uTopTex, vUv);
  vec3 b = base.rgb;
  vec3 s = top.rgb;
  vec3 blended = s;

  if (uBlendMode == 1) {
    blended = 1.0 - (1.0 - b) * (1.0 - s);
  } else if (uBlendMode == 2) {
    blended = b * s;
  } else if (uBlendMode == 3) {
    blended = vec3(overlayCh(b.r, s.r), overlayCh(b.g, s.g), overlayCh(b.b, s.b));
  } else if (uBlendMode == 4) {
    blended = min(vec3(1.0), b + s);
  } else if (uBlendMode == 5) {
    blended = abs(b - s);
  }

  vec3 outRgb = mix(b, blended, top.a);
  float outA = max(base.a, top.a);
  fragColor = vec4(outRgb, outA);
}
`;

export const COLOR_GRADE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uCurveTex;
uniform sampler2D uLutTex;
uniform int uHasLut;
uniform float uLutSize;
uniform float uLutStrength;

uniform float uExposure;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;
uniform float uTint;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uVibrance;
uniform float uGamma;

uniform vec2 uWheelShadows;
uniform vec2 uWheelMidtones;
uniform vec2 uWheelHighlights;

in vec2 vUv;
out vec4 fragColor;

vec3 sampleLut(vec3 c) {
  float N = max(2.0, uLutSize);
  vec3 sc = clamp(c, 0.0, 1.0) * (N - 1.0);
  float b0 = floor(sc.b);
  float b1 = min(N - 1.0, b0 + 1.0);
  float bf = sc.b - b0;

  vec2 uv0 = vec2((b0 * N + sc.r + 0.5) / (N * N), (sc.g + 0.5) / N);
  vec2 uv1 = vec2((b1 * N + sc.r + 0.5) / (N * N), (sc.g + 0.5) / N);
  return mix(texture(uLutTex, uv0).rgb, texture(uLutTex, uv1).rgb, bf);
}

vec3 wheelTint(vec2 w) {
  // Convert x,y wheel offset into RGB shift
  return vec3(w.x * 0.28 + w.y * 0.08, -w.x * 0.14 + w.y * 0.22, -w.x * 0.18 - w.y * 0.26);
}

void main() {
  vec4 src = texture(uTex, vUv);
  vec3 c = src.rgb;

  // Exposure & Brightness
  c *= pow(2.0, uExposure);
  c += uBrightness;

  // Temperature & Tint
  c.r += uTemperature * 0.22;
  c.b -= uTemperature * 0.22;
  c.g += uTint * 0.18;

  // Contrast
  c = (c - 0.5) * (1.0 + uContrast) + 0.5;

  // Blacks & Whites
  c = c + uBlacks * (1.0 - c) * 0.35 + uWhites * c * 0.35;

  // Shadows & Highlights tonal masks
  float luma = dot(clamp(c, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
  float shadowMask = pow(1.0 - luma, 2.0);
  float highMask = pow(luma, 2.0);
  float midMask = 1.0 - abs(luma - 0.5) * 2.0;

  c += uShadows * shadowMask * 0.45;
  c += uHighlights * highMask * 0.45;

  // 3-Way Color Wheels
  c += wheelTint(uWheelShadows) * shadowMask;
  c += wheelTint(uWheelMidtones) * max(0.0, midMask);
  c += wheelTint(uWheelHighlights) * highMask;

  // Gamma
  c = pow(max(c, vec3(0.0)), vec3(1.0 / max(0.2, uGamma)));

  // Vibrance & Saturation
  float maxC = max(c.r, max(c.g, c.b));
  float minC = min(c.r, min(c.g, c.b));
  float satNow = maxC - minC;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(lum), c, 1.0 + uVibrance * (1.0 - satNow));
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.0 + uSaturation);

  c = clamp(c, 0.0, 1.0);

  // RGB Curves lookup (uCurveTex stores R,G,B and Master in alpha)
  c.r = texture(uCurveTex, vec2(c.r, 0.5)).r;
  c.g = texture(uCurveTex, vec2(c.g, 0.5)).g;
  c.b = texture(uCurveTex, vec2(c.b, 0.5)).b;
  c.r = texture(uCurveTex, vec2(c.r, 0.5)).a;
  c.g = texture(uCurveTex, vec2(c.g, 0.5)).a;
  c.b = texture(uCurveTex, vec2(c.b, 0.5)).a;

  // 3D LUT
  if (uHasLut == 1) {
    vec3 lutCol = sampleLut(c);
    c = mix(c, lutCol, uLutStrength);
  }

  fragColor = vec4(clamp(c, 0.0, 1.0), src.a);
}
`;

export const SHARPEN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uIntensity;
uniform float uStructure;
uniform float uFineDetails;
uniform float uTexture;
uniform float uEdgeEnhance;
uniform float uColorSharpen;
uniform vec3 uRgbControl;
uniform float uRedS;
uniform float uBlueS;
uniform float uGreenS;
uniform float uYellowS;
uniform float uOrangeS;
uniform float uPinkS;
uniform float uMasking;
uniform float uNoiseControl;
uniform int uCompareActive;
uniform float uComparePos;
in vec2 vUv;
out vec4 fragColor;

float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  vec4 orig = texture(uTex, vUv);
  if (uCompareActive == 1 && vUv.x < uComparePos) {
    fragColor = orig;
    return;
  }

  vec2 t = uTexel;
  vec3 cN = texture(uTex, vUv + vec2(0.0, -t.y)).rgb;
  vec3 cS = texture(uTex, vUv + vec2(0.0,  t.y)).rgb;
  vec3 cE = texture(uTex, vUv + vec2( t.x, 0.0)).rgb;
  vec3 cW = texture(uTex, vUv + vec2(-t.x, 0.0)).rgb;
  vec3 cNE = texture(uTex, vUv + vec2( t.x, -t.y)).rgb;
  vec3 cNW = texture(uTex, vUv + vec2(-t.x, -t.y)).rgb;
  vec3 cSE = texture(uTex, vUv + vec2( t.x,  t.y)).rgb;
  vec3 cSW = texture(uTex, vUv + vec2(-t.x,  t.y)).rgb;

  // Multi-scale blur approximations for Fine Details, Texture, Structure
  vec3 fineBlur = (cN + cS + cE + cW + cNE + cNW + cSE + cSW + orig.rgb) / 9.0;
  vec2 t2 = t * 2.5;
  vec3 midBlur = (
    texture(uTex, vUv + vec2(t2.x, 0.0)).rgb +
    texture(uTex, vUv - vec2(t2.x, 0.0)).rgb +
    texture(uTex, vUv + vec2(0.0, t2.y)).rgb +
    texture(uTex, vUv - vec2(0.0, t2.y)).rgb +
    orig.rgb
  ) / 5.0;
  vec2 t4 = t * 5.0;
  vec3 wideBlur = (
    texture(uTex, vUv + vec2(t4.x, t4.y)).rgb +
    texture(uTex, vUv + vec2(-t4.x, t4.y)).rgb +
    texture(uTex, vUv + vec2(t4.x, -t4.y)).rgb +
    texture(uTex, vUv + vec2(-t4.x, -t4.y)).rgb +
    midBlur
  ) / 5.0;

  // Sobel edge strength
  float gx = -lum(cNW) - 2.0*lum(cW) - lum(cSW) + lum(cNE) + 2.0*lum(cE) + lum(cSE);
  float gy = -lum(cNW) - 2.0*lum(cN) - lum(cNE) + lum(cSW) + 2.0*lum(cS) + lum(cSE);
  float edgeMag = sqrt(gx * gx + gy * gy);

  // Noise gate & masking
  vec3 fineHP = orig.rgb - fineBlur;
  vec3 texHP = fineBlur - midBlur;
  vec3 structHP = midBlur - wideBlur;

  float detailMag = length(fineHP);
  float noiseGate = smoothstep(uNoiseControl * 0.06, uNoiseControl * 0.06 + 0.03, detailMag);
  float edgeMask = smoothstep(uMasking * 0.25, uMasking * 0.25 + 0.15, edgeMag);

  vec3 totalHP =
    fineHP * (uFineDetails * 2.2 + uIntensity * 1.8) * noiseGate +
    texHP * (uTexture * 1.6) +
    structHP * (uStructure * 1.4) +
    fineHP * (edgeMag * uEdgeEnhance * 2.5);

  // Selective Hue Boost Weights
  vec3 c = orig.rgb;
  float rW = clamp(c.r - max(c.g, c.b), 0.0, 1.0);
  float gW = clamp(c.g - max(c.r, c.b), 0.0, 1.0);
  float bW = clamp(c.b - max(c.r, c.g), 0.0, 1.0);
  float yW = clamp(min(c.r, c.g) - c.b, 0.0, 1.0);
  float oW = clamp(c.r * 0.8 + c.g * 0.45 - c.b, 0.0, 1.0) * step(c.g, c.r);
  float pW = clamp(min(c.r, c.b) - c.g, 0.0, 1.0);

  float hueGain = 1.0 + rW * uRedS * 1.8 + gW * uGreenS * 1.8 + bW * uBlueS * 1.8 +
                  yW * uYellowS * 1.8 + oW * uOrangeS * 1.8 + pW * uPinkS * 1.8;

  // Separate Luma vs Chroma sharpening
  float hpLum = lum(totalHP);
  vec3 hpChroma = totalHP - vec3(hpLum);
  vec3 sharpDelta = (vec3(hpLum) + hpChroma * (0.25 + uColorSharpen * 1.5)) * uRgbControl * hueGain;
  sharpDelta *= mix(1.0, edgeMask, clamp(uMasking, 0.0, 1.0));

  vec3 result = clamp(orig.rgb + sharpDelta, 0.0, 1.0);
  fragColor = vec4(result, orig.a);
}
`;

export const GLASS_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uTime;
uniform float uBlur;
uniform float uRefraction;
uniform float uFrost;
uniform vec3 uOverlayTint;
uniform float uOverlayAlpha;
uniform float uGlassBreak;
uniform float uReflection;
uniform float uTransparency;
uniform float uDistortion;
uniform float uHighlight;
uniform float uShadow;
uniform float uAnimateSpeed;
in vec2 vUv;
out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  vec3 a = fract(p.xyx * vec3(123.34, 234.34, 345.65));
  a += dot(a, a + 34.45);
  return fract(vec2(a.x * a.y, a.y * a.z));
}

// Returns vec3(minDist, edgeDist, cellId)
vec3 voronoi(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  vec2 mg, mr;
  float md = 8.0;
  float id = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md) {
        md = d;
        mr = r;
        mg = g;
        id = o.x;
      }
    }
  }
  md = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = mg + vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      vec2 r = g + o - f;
      if (dot(mr - r, mr - r) > 1e-5) {
        md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));
      }
    }
  }
  return vec3(length(mr), md, id);
}

void main() {
  vec4 orig = texture(uTex, vUv);
  float t = uTime * uAnimateSpeed;

  // Base optical refraction waves
  vec2 waveOffset = vec2(
    sin(vUv.y * 18.0 + t * 1.4) * cos(vUv.x * 12.0 - t),
    cos(vUv.x * 16.0 - t * 1.1) * sin(vUv.y * 14.0 + t)
  ) * (uRefraction * 0.032 * (0.4 + uDistortion));

  // Frosted micro-scatter
  vec2 frostJitter = (hash22(vUv * 420.0 + fract(t * 0.05)) - 0.5) * (uFrost * 0.025);

  // Glass Break Voronoi Facets & Cracks
  float crackLine = 0.0;
  vec2 shardShift = vec2(0.0);
  if (uGlassBreak > 0.01) {
    vec3 vor = voronoi(vUv * (4.0 + uGlassBreak * 7.0));
    crackLine = 1.0 - smoothstep(0.008, 0.045, vor.y);
    vec2 cellVec = hash22(vec2(vor.z * 31.0, vor.z * 17.0)) - 0.5;
    shardShift = cellVec * (uGlassBreak * 0.065 * (0.5 + uDistortion));
  }

  vec2 refrUv = clamp(vUv + waveOffset + frostJitter + shardShift, 0.001, 0.999);

  // Glass blur sampling
  vec3 glassCol = vec3(0.0);
  float blurRad = uBlur * 12.0;
  if (blurRad > 0.15) {
    vec2 off = uTexel * blurRad;
    glassCol += texture(uTex, refrUv).rgb * 0.24;
    glassCol += texture(uTex, clamp(refrUv + vec2(off.x, 0.0), 0.0, 1.0)).rgb * 0.12;
    glassCol += texture(uTex, clamp(refrUv - vec2(off.x, 0.0), 0.0, 1.0)).rgb * 0.12;
    glassCol += texture(uTex, clamp(refrUv + vec2(0.0, off.y), 0.0, 1.0)).rgb * 0.12;
    glassCol += texture(uTex, clamp(refrUv - vec2(0.0, off.y), 0.0, 1.0)).rgb * 0.12;
    glassCol += texture(uTex, clamp(refrUv + off, 0.0, 1.0)).rgb * 0.07;
    glassCol += texture(uTex, clamp(refrUv - off, 0.0, 1.0)).rgb * 0.07;
    glassCol += texture(uTex, clamp(refrUv + vec2(off.x, -off.y), 0.0, 1.0)).rgb * 0.07;
    glassCol += texture(uTex, clamp(refrUv + vec2(-off.x, off.y), 0.0, 1.0)).rgb * 0.07;
  } else {
    glassCol = texture(uTex, refrUv).rgb;
  }

  // Tint overlay
  glassCol = mix(glassCol, uOverlayTint, clamp(uOverlayAlpha, 0.0, 0.85));

  // Specular Reflection Streak
  float diag = vUv.x * 0.75 + vUv.y * 0.55 - fract(t * 0.18) * 2.2 + 0.5;
  float streak = exp(-pow(diag * 4.5, 2.0)) * uReflection * 0.55;
  float fresnel = pow(length(vUv - 0.5) * 1.4, 2.0) * uReflection * 0.35;

  // Highlight, Shadow, and Cracks
  glassCol += vec3(streak + fresnel) * (0.5 + uHighlight);
  glassCol *= 1.0 - (pow(length(vUv - 0.5) * 1.15, 2.0) * uShadow * 0.45);
  glassCol = mix(glassCol, vec3(0.92, 0.98, 1.0), crackLine * (0.55 + uHighlight * 0.45));

  vec3 finalRgb = mix(orig.rgb, clamp(glassCol, 0.0, 1.0), clamp(uTransparency, 0.0, 1.0));
  fragColor = vec4(finalRgb, orig.a);
}
`;

export const EFFECT_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform vec2 uRes;
uniform float uTime;
uniform int uKernel;
uniform float uIntensity;
uniform float uP1;
uniform float uP2;
uniform float uP3;
in vec2 vUv;
out vec4 fragColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0/3.0, 1.0/3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
  vec4 orig = texture(uTex, vUv);
  vec3 outCol = orig.rgb;
  float mixAmt = clamp(uIntensity, 0.0, 1.0);

  if (uKernel == 1) {
    // Sharpen / S-Sharpen / Color Sharpen / RGB Sharpen
    vec2 t = uTexel * (1.0 + uP1 * 2.2);
    vec3 blur = (
      texture(uTex, vUv + vec2(t.x, 0.0)).rgb +
      texture(uTex, vUv - vec2(t.x, 0.0)).rgb +
      texture(uTex, vUv + vec2(0.0, t.y)).rgb +
      texture(uTex, vUv - vec2(0.0, t.y)).rgb
    ) * 0.25;
    vec3 hp = orig.rgb - blur;
    float gate = smoothstep(uP2 * 0.08, uP2 * 0.08 + 0.04, length(hp));
    vec3 chWeight = vec3(0.7 + uP1 * 0.6, 0.7 + uP2 * 0.6, 0.7 + uP3 * 0.6);
    float lhp = lum(hp);
    vec3 sharp = mix(vec3(lhp), hp, 0.3 + uP3 * 0.9) * chWeight;
    outCol = clamp(orig.rgb + sharp * (1.6 + mixAmt * 2.2) * gate, 0.0, 1.0);
  } else if (uKernel == 2) {
    // Gaussian / Soft Blur
    float rad = 1.0 + uP1 * 16.0;
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        float w = exp(-float(x*x + y*y) / 4.5);
        vec2 uv = clamp(vUv + vec2(float(x), float(y)) * uTexel * rad, 0.0, 1.0);
        acc += texture(uTex, uv).rgb * w;
        wSum += w;
      }
    }
    vec3 blurred = acc / wSum;
    outCol = mix(orig.rgb, blurred + blurred * uP2 * 0.25, mixAmt);
  } else if (uKernel == 3) {
    // Directional / Motion Blur
    float ang = uP1 * 6.28318;
    vec2 dir = vec2(cos(ang), sin(ang)) * uTexel * (4.0 + uP2 * 26.0) * mixAmt;
    vec3 acc = vec3(0.0);
    for (int i = -4; i <= 4; i++) {
      acc += texture(uTex, clamp(vUv + dir * float(i) * 0.25, 0.0, 1.0)).rgb;
    }
    outCol = acc / 9.0;
  } else if (uKernel == 4) {
    // Zoom / Radial Blur
    vec2 center = vec2(uP1, uP2);
    vec2 delta = vUv - center;
    vec3 acc = vec3(0.0);
    float spin = uP1 > 0.75 ? 1.0 : 0.0;
    for (int i = 0; i < 8; i++) {
      float f = float(i) / 7.0 * mixAmt * 0.14;
      vec2 uv = spin > 0.5
        ? center + vec2(delta.x * cos(f) - delta.y * sin(f), delta.x * sin(f) + delta.y * cos(f))
        : vUv - delta * f * (0.6 + uP3);
      acc += texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
    }
    outCol = acc / 8.0;
  } else if (uKernel == 5) {
    // Glow / Neon Glow
    float rad = 2.0 + uP2 * 14.0;
    vec3 bloom = vec3(0.0);
    for (int i = -2; i <= 2; i++) {
      for (int j = -2; j <= 2; j++) {
        vec3 s = texture(uTex, clamp(vUv + vec2(float(i), float(j)) * uTexel * rad, 0.0, 1.0)).rgb;
        float br = max(0.0, lum(s) - uP1 * 0.75);
        bloom += s * br;
      }
    }
    bloom /= 14.0;
    vec3 tint = mix(vec3(1.0), hsv2rgb(vec3(uP3, 0.85, 1.0)), step(0.55, uP3));
    outCol = clamp(orig.rgb + bloom * tint * (1.2 + mixAmt * 2.4), 0.0, 1.0);
  } else if (uKernel == 6) {
    // RGB Split / Chromatic Aberration
    float ang = uP2 * 6.28318;
    vec2 dir = (vec2(cos(ang), sin(ang)) * 0.5 + (vUv - 0.5) * uP2) * (0.004 + uP1 * 0.032) * mixAmt;
    float pulse = 1.0 + 0.35 * sin(uTime * (2.0 + uP3 * 12.0));
    dir *= pulse;
    float r = texture(uTex, clamp(vUv + dir, 0.0, 1.0)).r;
    float g = orig.g;
    float b = texture(uTex, clamp(vUv - dir, 0.0, 1.0)).b;
    outCol = vec3(r, g, b);
  } else if (uKernel == 7) {
    // Glass / Glass Break Effect
    float tiles = 6.0 + uP3 * 22.0;
    vec2 cell = floor(vUv * tiles);
    vec2 jitter = (vec2(hash(cell), hash(cell + 19.3)) - 0.5) * uP1 * 0.06 * mixAmt;
    float edge = step(0.92, fract(vUv.x * tiles)) + step(0.92, fract(vUv.y * tiles));
    vec3 c = texture(uTex, clamp(vUv + jitter, 0.0, 1.0)).rgb;
    outCol = mix(c, vec3(0.9, 0.97, 1.0), clamp(edge, 0.0, 1.0) * uP2 * 0.55 * mixAmt);
  } else if (uKernel == 8) {
    // Glitch / Digital Tear
    float row = floor(vUv.y * (16.0 + uP1 * 64.0));
    float tick = floor(uTime * (4.0 + uP3 * 20.0));
    float rnd = hash(vec2(row, tick));
    float shift = (rnd > (1.0 - mixAmt * 0.45)) ? (hash(vec2(row + 7.0, tick)) - 0.5) * (0.04 + uP2 * 0.14) : 0.0;
    float r = texture(uTex, clamp(vUv + vec2(shift * 1.4, 0.0), 0.0, 1.0)).r;
    float g = texture(uTex, clamp(vUv + vec2(shift, 0.0), 0.0, 1.0)).g;
    float b = texture(uTex, clamp(vUv - vec2(shift * 1.2, 0.0), 0.0, 1.0)).b;
    float scan = 1.0 - 0.14 * mixAmt * step(0.5, fract(vUv.y * 120.0));
    outCol = vec3(r, g, b) * scan;
  } else if (uKernel == 9) {
    // Camera Shake / Velocity / Zoom Pulse
    float freq = 3.0 + uP1 * 28.0;
    float amp = (0.008 + uP2 * 0.045) * mixAmt;
    vec2 shake = vec2(sin(uTime * freq) * cos(uTime * freq * 0.7), cos(uTime * freq * 1.3)) * amp;
    float zoom = 1.0 + sin(uTime * (2.0 + uP1 * 8.0)) * (0.04 + uP2 * 0.12) * mixAmt;
    vec2 uv = (vUv - 0.5) / zoom + 0.5 + shake;
    outCol = texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
  } else if (uKernel == 10) {
    // Flash / Fade
    float pulse = pow(0.5 + 0.5 * sin(uTime * (3.0 + uP1 * 18.0)), 4.0);
    vec3 flashCol = mix(vec3(1.0), vec3(0.4, 0.9, 1.0), uP2);
    vec3 flashed = mix(orig.rgb, flashCol, pulse * mixAmt * 0.75);
    vec3 faded = orig.rgb * (1.0 - uP2 * 0.45) + uP1 * 0.22;
    outCol = mix(faded, flashed, step(0.45, uP3));
  } else if (uKernel == 11) {
    // Cinematic / Film Grain / Noise
    vec3 c = orig.rgb;
    // Teal & Orange subtle split
    float l = lum(c);
    vec3 cine = mix(c * vec3(0.88, 1.02, 1.1), c * vec3(1.12, 1.02, 0.88), l);
    c = mix(c, cine, uP2 * 0.55 * mixAmt);
    float n = (hash(vUv * uRes + fract(uTime * 19.3) * 100.0) - 0.5) * (0.14 + uP1 * 0.24) * mixAmt;
    c += vec3(n);
    // Optional cinema bar
    if (uP3 > 0.7 && (vUv.y < 0.09 || vUv.y > 0.91)) c = vec3(0.0);
    outCol = clamp(c, 0.0, 1.0);
  } else if (uKernel == 12) {
    // VHS / Retro
    float wobble = sin(vUv.y * 45.0 + uTime * 8.0) * 0.004 * uP1 * mixAmt;
    float r = texture(uTex, clamp(vUv + vec2(wobble + 0.005 * uP3, 0.0), 0.0, 1.0)).r;
    float g = texture(uTex, clamp(vUv + vec2(wobble, 0.0), 0.0, 1.0)).g;
    float b = texture(uTex, clamp(vUv + vec2(wobble - 0.005 * uP3, 0.0), 0.0, 1.0)).b;
    vec3 c = vec3(r, g, b);
    float scan = 1.0 - (0.22 * uP2 * mixAmt) * (0.5 + 0.5 * sin(vUv.y * uRes.y * 0.8));
    c *= scan;
    c = mix(c, vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131))), uP2 * 0.35);
    outCol = clamp(c, 0.0, 1.0);
  } else if (uKernel == 13) {
    // Cartoon / Outline / Edge Detection / Emboss
    vec2 t = uTexel * (1.0 + uP2 * 2.0);
    vec3 c1 = texture(uTex, vUv - t).rgb;
    vec3 c2 = texture(uTex, vUv + t).rgb;
    float edge = length(c1 - c2);
    float levels = max(2.0, 8.0 - uP1 * 5.0);
    vec3 quant = floor(orig.rgb * levels) / levels;
    vec3 emboss = vec3(0.5) + (c2 - c1) * (2.0 + uP1 * 3.0);
    vec3 toon = quant * (1.0 - smoothstep(0.18, 0.45, edge) * uP2);
    vec3 edgeOnly = hsv2rgb(vec3(uP3, 0.9, clamp(edge * 4.0, 0.0, 1.0)));
    outCol = mix(orig.rgb, mix(toon, mix(edgeOnly, emboss, step(0.65, uP3) * step(uP1, 0.65)), step(0.55, uP2) * step(uP3, 0.8)), mixAmt);
  } else if (uKernel == 14) {
    // Colorize / Gradient
    float l = lum(orig.rgb);
    vec3 colA = hsv2rgb(vec3(uP2, 0.85, 1.0));
    vec3 colB = hsv2rgb(vec3(uP3, 0.85, 1.0));
    float ang = uP1 * 6.28318;
    float gradT = clamp(dot(vUv - 0.5, vec2(cos(ang), sin(ang))) + 0.5, 0.0, 1.0);
    vec3 gradCol = mix(colA, colB, gradT);
    vec3 tinted = mix(vec3(l) * colA, mix(orig.rgb, gradCol, 0.45), uP3);
    outCol = mix(orig.rgb, tinted, mixAmt);
  } else if (uKernel == 15) {
    // Pixelation
    float px = max(2.0, 4.0 + uP1 * 48.0 * mixAmt);
    vec2 grid = vec2(px) / uRes;
    vec2 uv = (floor(vUv / grid) + 0.5) * grid;
    vec3 c = texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
    vec2 cellUv = fract(vUv / grid);
    float gap = step(uP2 * 0.3, cellUv.x) * step(uP2 * 0.3, cellUv.y);
    outCol = c * mix(1.0, gap, uP2);
  } else if (uKernel == 16) {
    // Distortion / Warp / Wave / Ripple
    vec2 p = vUv - 0.5;
    float r = length(p);
    float t = uTime * (1.5 + uP3 * 6.0);
    float wave = sin(r * (12.0 + uP1 * 28.0) - t) * 0.025 * uP2 * mixAmt;
    float bulge = r * (1.0 + (uP1 - 0.4) * 0.9 * (1.0 - r) * mixAmt);
    vec2 uv = 0.5 + normalize(p + 1e-5) * (bulge + wave);
    uv.x += sin(vUv.y * (8.0 + uP1 * 18.0) + t) * 0.02 * uP2 * mixAmt;
    outCol = texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
  } else if (uKernel == 17) {
    // Mirror / Kaleidoscope
    vec2 p = vUv - 0.5;
    if (uP1 > 0.45) {
      float segs = floor(4.0 + uP1 * 10.0);
      float a = atan(p.y, p.x) + uTime * uP2 * 0.8;
      float r = length(p) / max(0.35, 0.5 + uP3 * 0.8);
      float sector = 6.28318 / segs;
      a = mod(a, sector);
      a = abs(a - sector * 0.5);
      vec2 uv = 0.5 + vec2(cos(a), sin(a)) * r;
      outCol = texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
    } else {
      vec2 uv = vec2(uP1 < 0.3 ? abs(vUv.x - 0.5) + 0.5 : vUv.x, uP1 >= 0.2 ? abs(vUv.y - 0.5) + 0.5 : vUv.y);
      outCol = texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
    }
  } else if (uKernel == 18) {
    // Vignette / Lens / Light Leak / Lens Flare / Shadow / Masking
    float d = length(vUv - 0.5);
    float vig = 1.0 - smoothstep(0.3 + uP1 * 0.35, 0.85, d) * mixAmt * 0.85;
    vec2 flarePos = vec2(uP1, uP2);
    float fd = length(vUv - flarePos);
    vec3 flare = vec3(0.35, 0.78, 1.0) * exp(-fd * (5.0 - uP3 * 2.5)) * mixAmt * (0.4 + uP3 * 0.9);
    float leak = exp(-length(vUv - vec2(fract(uP1 + uTime * 0.06), 0.2)) * 2.8) * uP2 * mixAmt;
    vec3 leakCol = hsv2rgb(vec3(uP2, 0.85, 1.0)) * leak * 0.7;
    outCol = clamp(orig.rgb * vig + flare + leakCol, 0.0, 1.0);
  } else if (uKernel == 19) {
    // 3D-Style Perspective Tilt & Anaglyph
    vec2 p = vUv - 0.5;
    float tiltX = (uP1 - 0.5) * 0.8 * mixAmt;
    float tiltY = (uP2 - 0.5) * 0.8 * mixAmt;
    float z = 1.0 + p.x * tiltX + p.y * tiltY;
    vec2 uv = p / max(0.35, z) + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      outCol = vec3(0.03, 0.04, 0.07);
    } else {
      float sep = uP3 * 0.012 * mixAmt;
      outCol = vec3(
        texture(uTex, clamp(uv + vec2(sep, 0.0), 0.0, 1.0)).r,
        texture(uTex, uv).g,
        texture(uTex, clamp(uv - vec2(sep, 0.0), 0.0, 1.0)).b
      );
    }
  } else if (uKernel == 20) {
    // Particle Overlays (procedural sparkling bokeh / dust / embers)
    vec3 pGlow = vec3(0.0);
    float count = 10.0 + uP1 * 18.0;
    vec3 pColor = hsv2rgb(vec3(uP3, 0.8, 1.0));
    for (int i = 0; i < 24; i++) {
      if (float(i) >= count) break;
      float fi = float(i);
      vec2 pos = vec2(
        fract(hash(vec2(fi, 1.7)) + uTime * 0.05 * (0.3 + uP2) * (hash(vec2(fi, 3.1)) - 0.5)),
        fract(hash(vec2(fi, 9.2)) - uTime * (0.04 + uP2 * 0.16) * (0.4 + hash(vec2(fi, 5.4))))
      );
      float size = 0.012 + 0.025 * hash(vec2(fi, 7.7));
      float d = length(vUv - pos);
      pGlow += pColor * smoothstep(size, 0.0, d) * (0.4 + 0.6 * sin(uTime * 3.0 + fi));
    }
    outCol = clamp(orig.rgb + pGlow * mixAmt, 0.0, 1.0);
  }

  fragColor = vec4(outCol, orig.a);
}
`;
