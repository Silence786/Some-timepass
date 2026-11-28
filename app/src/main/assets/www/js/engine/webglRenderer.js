// WebGL2 Multi-Pass Compositor, Color Grading, S-Sharpen, Glass FX & Effects Pipeline

import {
  BASE_VERT,
  LAYER_VERT,
  PASSTHROUGH_FRAG,
  LAYER_MASK_FRAG,
  COMPOSITE_BLEND_FRAG,
  COLOR_GRADE_FRAG,
  SHARPEN_FRAG,
  GLASS_FRAG,
  EFFECT_FRAG,
} from './shaders.js';
import { evaluateClipTransform } from './animation.js';
import { ASPECT_RATIOS, store } from '../core/state.js';

const MASK_MAP = {
  none: 0,
  circle: 1,
  rect: 2,
  linear: 3,
  radial: 4,
  diamond: 5,
  star: 6,
  heart: 7,
};

const BLEND_MAP = {
  normal: 0,
  screen: 1,
  multiply: 2,
  overlay: 3,
  add: 4,
  difference: 5,
};

function hexToRgbNorm(hex) {
  const clean = (hex || '#ffffff').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean.padEnd(6, '0');
  const num = parseInt(full, 16) || 0;
  return [
    ((num >> 16) & 255) / 255,
    ((num >> 8) & 255) / 255,
    (num & 255) / 255,
  ];
}

// Evaluate monotone piecewise linear/smooth curve into 256-entry LUT byte array
function buildCurveLUTData(curves) {
  const data = new Uint8Array(256 * 4);
  const evalCurve = (pts, x) => {
    if (!pts || pts.length < 2) return x;
    const sorted = [...pts].sort((a, b) => a[0] - b[0]);
    if (x <= sorted[0][0]) return sorted[0][1];
    const last = sorted[sorted.length - 1];
    if (x >= last[0]) return last[1];
    for (let i = 0; i < sorted.length - 1; i++) {
      const p0 = sorted[i];
      const p1 = sorted[i + 1];
      if (x >= p0[0] && x <= p1[0]) {
        const t = (x - p0[0]) / Math.max(1e-5, p1[0] - p0[0]);
        const smooth = t * t * (3 - 2 * t);
        return Math.max(0, Math.min(1, p0[1] + (p1[1] - p0[1]) * smooth));
      }
    }
    return x;
  };
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    data[i * 4] = Math.round(evalCurve(curves?.r, x) * 255);
    data[i * 4 + 1] = Math.round(evalCurve(curves?.g, x) * 255);
    data[i * 4 + 2] = Math.round(evalCurve(curves?.b, x) * 255);
    data[i * 4 + 3] = Math.round(evalCurve(curves?.master, x) * 255);
  }
  return data;
}

export class WebGLCompositor {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!this.gl) {
      throw new Error('WebGL2 is required for GPU video rendering.');
    }
    this.programs = {};
    this.mediaTextures = new Map();
    this.textCanvasCache = new Map();
    this.lutTextures = new Map();
    this.fbos = [];
    this.fboWidth = 0;
    this.fboHeight = 0;
    this._initGL();
  }

  _compileShader(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`GLSL compile error: ${log}`);
    }
    return sh;
  }

  _createProgram(vsSrc, fsSrc) {
    const gl = this.gl;
    const vs = this._compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`GL link error: ${gl.getProgramInfoLog(prog)}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  }

  _initGL() {
    const gl = this.gl;
    // Fullscreen quad VAO
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 0,
       1, -1, 1, 0,
      -1,  1, 0, 1,
       1,  1, 1, 1,
    ]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);

    this.programs.passthrough = this._createProgram(BASE_VERT, PASSTHROUGH_FRAG);
    this.programs.layerMask = this._createProgram(LAYER_VERT, LAYER_MASK_FRAG);
    this.programs.blend = this._createProgram(BASE_VERT, COMPOSITE_BLEND_FRAG);
    this.programs.colorGrade = this._createProgram(BASE_VERT, COLOR_GRADE_FRAG);
    this.programs.sharpen = this._createProgram(BASE_VERT, SHARPEN_FRAG);
    this.programs.glass = this._createProgram(BASE_VERT, GLASS_FRAG);
    this.programs.effect = this._createProgram(BASE_VERT, EFFECT_FRAG);

    // 1D Curve texture (256x1)
    this.curveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.ensureFBOs(640, 640);
  }

  ensureFBOs(width, height) {
    const gl = this.gl;
    const w = Math.max(64, Math.round(width));
    const h = Math.max(64, Math.round(height));
    if (this.fboWidth === w && this.fboHeight === h && this.fbos.length === 4) return;

    this.fbos.forEach(f => {
      gl.deleteFramebuffer(f.fbo);
      gl.deleteTexture(f.tex);
    });
    this.fbos = [];
    this.fboWidth = w;
    this.fboHeight = h;

    for (let i = 0; i < 4; i++) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.fbos.push({ fbo, tex });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _getOrUploadSourceTexture(clip) {
    const gl = this.gl;
    let sourceEl = null;
    let mediaW = 1080;
    let mediaH = 1080;
    let cacheKey = clip.mediaId || clip.id;

    if (clip.type === 'text') {
      sourceEl = this._renderTextBitmap(clip);
      cacheKey = `text_${clip.id}`;
      mediaW = sourceEl.width;
      mediaH = sourceEl.height;
    } else if (clip.mediaId) {
      const asset = store.mediaAssets.get(clip.mediaId);
      if (!asset || !asset.element) return null;
      sourceEl = asset.element;
      if (asset.kind === 'video') {
        if (sourceEl.readyState < 2) return null;
        mediaW = sourceEl.videoWidth || asset.width || 1280;
        mediaH = sourceEl.videoHeight || asset.height || 720;
      } else {
        mediaW = sourceEl.naturalWidth || asset.width || 1080;
        mediaH = sourceEl.naturalHeight || asset.height || 1080;
      }
    } else {
      return null;
    }

    let tex = this.mediaTextures.get(cacheKey);
    if (!tex) {
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.mediaTextures.set(cacheKey, tex);
    }

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceEl);
    } catch {
      return null;
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    return { tex, width: mediaW, height: mediaH };
  }

  _renderTextBitmap(clip) {
    const td = clip.textData || {};
    const sig = JSON.stringify(td);
    const cached = this.textCanvasCache.get(clip.id);
    if (cached && cached.sig === sig) return cached.canvas;

    const c = cached?.canvas || document.createElement('canvas');
    c.width = 1024;
    c.height = 512;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);

    const fontSize = Math.max(20, Math.min(180, td.fontSize || 64));
    ctx.font = `${td.bold ? '800' : '600'} ${fontSize}px ${td.fontFamily || 'sans-serif'}`;
    ctx.textAlign = td.align || 'center';
    ctx.textBaseline = 'middle';

    const lines = String(td.text || 'SILENT MOTION').split('\n');
    const lineHeight = fontSize * 1.2;
    const totalH = lines.length * lineHeight;
    const x = td.align === 'left' ? 80 : td.align === 'right' ? c.width - 80 : c.width / 2;

    if (td.bgColor && td.bgColor !== 'transparent') {
      ctx.fillStyle = td.bgColor;
      ctx.beginPath();
      ctx.roundRect(96, c.height / 2 - totalH / 2 - 22, c.width - 192, totalH + 44, 24);
      ctx.fill();
    }

    ctx.shadowColor = 'rgba(0, 229, 255, 0.55)';
    ctx.shadowBlur = td.shadowBlur ?? 10;

    lines.forEach((line, i) => {
      const y = c.height / 2 - totalH / 2 + lineHeight * (i + 0.5);
      if ((td.strokeWidth || 0) > 0) {
        ctx.lineWidth = td.strokeWidth * 2;
        ctx.strokeStyle = td.strokeColor || '#00E5FF';
        ctx.strokeText(line, x, y);
      }
      ctx.fillStyle = td.color || '#FFFFFF';
      ctx.fillText(line, x, y);
    });

    this.textCanvasCache.set(clip.id, { sig, canvas: c });
    return c;
  }

  _getLutTexture(lutId) {
    if (!lutId) return null;
    const lut = store.luts.get(lutId);
    if (!lut) return null;
    let tex = this.lutTextures.get(lutId);
    if (!tex) {
      const gl = this.gl;
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        lut.width,
        lut.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array(lut.data)
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.lutTextures.set(lutId, tex);
    }
    return { tex, size: lut.size };
  }

  renderFrame(project, timeSec, targetWidth, targetHeight) {
    if (!project) return;
    const gl = this.gl;
    if (this.canvas.width !== targetWidth || this.canvas.height !== targetHeight) {
      this.canvas.width = targetWidth;
      this.canvas.height = targetHeight;
    }
    this.ensureFBOs(targetWidth, targetHeight);

    const w = this.fboWidth;
    const h = this.fboHeight;
    const canvasAspect = w / h;

    // Clear master composite FBO (fbos[0])
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0].fbo);
    gl.viewport(0, 0, w, h);
    const bg = hexToRgbNorm(project.bgColor || '#05070c');
    gl.clearColor(bg[0], bg[1], bg[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Track rendering order from bottom track to top track (track index length-1 -> 0)
    const trackOrder = new Map();
    project.tracks.forEach((t, idx) => trackOrder.set(t.id, idx));

    const visibleClips = project.clips
      .filter(c => {
        if (c.type === 'audio') return false;
        const trk = project.tracks.find(t => t.id === c.trackId);
        if (trk?.muted) return false;
        return timeSec >= c.startTime && timeSec <= c.startTime + c.duration;
      })
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    let compIdx = 0; // fbos[0] holds current scene composite

    for (const clip of visibleClips) {
      const media = this._getOrUploadSourceTexture(clip);
      if (!media) continue;

      // 1. Render clip geometry + mask + keyframed transform into fbos[2]
      let layerSrcIdx = 2;
      let layerDstIdx = 3;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[layerSrcIdx].fbo);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const tf = evaluateClipTransform(clip, timeSec);
      const pLayer = this.programs.layerMask;
      gl.useProgram(pLayer);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, media.tex);
      gl.uniform1i(gl.getUniformLocation(pLayer, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(pLayer, 'uScale'), tf.scale, tf.scale);
      gl.uniform2f(gl.getUniformLocation(pLayer, 'uOffset'), tf.x, tf.y);
      gl.uniform1f(gl.getUniformLocation(pLayer, 'uRotation'), (tf.rotation * Math.PI) / 180);
      gl.uniform2f(gl.getUniformLocation(pLayer, 'uAnchor'), tf.anchorX, tf.anchorY);
      gl.uniform1f(gl.getUniformLocation(pLayer, 'uCanvasAspect'), canvasAspect);
      gl.uniform1f(gl.getUniformLocation(pLayer, 'uMediaAspect'), media.width / Math.max(1, media.height));
      gl.uniform1f(gl.getUniformLocation(pLayer, 'uOpacity'), tf.opacity);

      const m = clip.mask || {};
      gl.uniform1i(gl.getUniformLocation(pLayer, 'uMaskType'), MASK_MAP[m.type || 'none'] || 0);
      gl.uniform1f(gl.getUniformLocation(pLayer, 'uMaskFeather'), m.feather ?? 0.08);
      gl.uniform1f(gl.getUniformLocation(pLayer, 'uMaskScale'), m.scale ?? 0.75);
      gl.uniform2f(gl.getUniformLocation(pLayer, 'uMaskCenter'), m.x ?? 0.5, m.y ?? 0.5);
      gl.uniform1i(gl.getUniformLocation(pLayer, 'uMaskInvert'), m.invert ? 1 : 0);

      const mb = clip.motionBlur || 0;
      gl.uniform2f(
        gl.getUniformLocation(pLayer, 'uVelocity'),
        tf.velocityX * mb * 0.03,
        tf.velocityY * mb * 0.03
      );

      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      const swapLayer = () => {
        const tmp = layerSrcIdx;
        layerSrcIdx = layerDstIdx;
        layerDstIdx = tmp;
      };

      // 2. Color Grading Pass
      this._applyColorGradePass(clip, layerSrcIdx, layerDstIdx, w, h);
      swapLayer();

      // 3. S-Sharpen Pass
      if (clip.sharpen?.enabled) {
        const isSelected = clip.id === store.selectedClipId;
        this._applySharpenPass(
          clip.sharpen,
          layerSrcIdx,
          layerDstIdx,
          w,
          h,
          isSelected && store.compareWipe.active,
          store.compareWipe.position
        );
        swapLayer();
      }

      // 4. Glass FX Pass
      if (clip.glass?.enabled) {
        this._applyGlassPass(clip.glass, timeSec, layerSrcIdx, layerDstIdx, w, h);
        swapLayer();
      }

      // 5. Stacked Effects Library Passes
      if (clip.effects && clip.effects.length > 0) {
        for (const fx of clip.effects) {
          if (!fx.enabled) continue;
          this._applyEffectPass(fx, timeSec, layerSrcIdx, layerDstIdx, w, h);
          swapLayer();
        }
      }

      // 6. Composite layerSrcIdx onto compIdx -> nextCompIdx (toggle 0 <-> 1)
      const nextCompIdx = compIdx === 0 ? 1 : 0;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[nextCompIdx].fbo);
      gl.viewport(0, 0, w, h);
      const pBlend = this.programs.blend;
      gl.useProgram(pBlend);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos[compIdx].tex);
      gl.uniform1i(gl.getUniformLocation(pBlend, 'uBaseTex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.fbos[layerSrcIdx].tex);
      gl.uniform1i(gl.getUniformLocation(pBlend, 'uTopTex'), 1);
      gl.uniform1i(gl.getUniformLocation(pBlend, 'uBlendMode'), BLEND_MAP[clip.blendMode || 'normal'] || 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      compIdx = nextCompIdx;
    }

    // Blit final composite to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    const pOut = this.programs.passthrough;
    gl.useProgram(pOut);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[compIdx].tex);
    gl.uniform1i(gl.getUniformLocation(pOut, 'uTex'), 0);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  _applyColorGradePass(clip, srcIdx, dstIdx, w, h) {
    const gl = this.gl;
    const cg = clip.color || {};
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[dstIdx].fbo);
    gl.viewport(0, 0, w, h);
    const p = this.programs.colorGrade;
    gl.useProgram(p);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[srcIdx].tex);
    gl.uniform1i(gl.getUniformLocation(p, 'uTex'), 0);

    const curveBytes = buildCurveLUTData(cg.curves);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveBytes);
    gl.uniform1i(gl.getUniformLocation(p, 'uCurveTex'), 1);

    const lutObj = this._getLutTexture(cg.lutId);
    if (lutObj) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, lutObj.tex);
      gl.uniform1i(gl.getUniformLocation(p, 'uLutTex'), 2);
      gl.uniform1i(gl.getUniformLocation(p, 'uHasLut'), 1);
      gl.uniform1f(gl.getUniformLocation(p, 'uLutSize'), lutObj.size);
      gl.uniform1f(gl.getUniformLocation(p, 'uLutStrength'), cg.lutStrength ?? 1.0);
    } else {
      gl.uniform1i(gl.getUniformLocation(p, 'uHasLut'), 0);
    }

    gl.uniform1f(gl.getUniformLocation(p, 'uExposure'), cg.exposure || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uBrightness'), cg.brightness || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uContrast'), cg.contrast || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uSaturation'), cg.saturation || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uTemperature'), cg.temperature || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uTint'), cg.tint || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uHighlights'), cg.highlights || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uShadows'), cg.shadows || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uWhites'), cg.whites || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uBlacks'), cg.blacks || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uVibrance'), cg.vibrance || 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uGamma'), cg.gamma ?? 1.0);

    const wh = cg.wheels || {};
    gl.uniform2f(gl.getUniformLocation(p, 'uWheelShadows'), wh.shadows?.x || 0, wh.shadows?.y || 0);
    gl.uniform2f(gl.getUniformLocation(p, 'uWheelMidtones'), wh.midtones?.x || 0, wh.midtones?.y || 0);
    gl.uniform2f(gl.getUniformLocation(p, 'uWheelHighlights'), wh.highlights?.x || 0, wh.highlights?.y || 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _applySharpenPass(s, srcIdx, dstIdx, w, h, compareActive, comparePos) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[dstIdx].fbo);
    gl.viewport(0, 0, w, h);
    const p = this.programs.sharpen;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[srcIdx].tex);
    gl.uniform1i(gl.getUniformLocation(p, 'uTex'), 0);
    gl.uniform2f(gl.getUniformLocation(p, 'uTexel'), 1 / w, 1 / h);
    gl.uniform1f(gl.getUniformLocation(p, 'uIntensity'), s.intensity ?? 0.45);
    gl.uniform1f(gl.getUniformLocation(p, 'uStructure'), s.structure ?? 0.25);
    gl.uniform1f(gl.getUniformLocation(p, 'uFineDetails'), s.fineDetails ?? 0.35);
    gl.uniform1f(gl.getUniformLocation(p, 'uTexture'), s.texture ?? 0.2);
    gl.uniform1f(gl.getUniformLocation(p, 'uEdgeEnhance'), s.edgeEnhance ?? 0.3);
    gl.uniform1f(gl.getUniformLocation(p, 'uColorSharpen'), s.colorSharpen ?? 0.15);
    gl.uniform3f(gl.getUniformLocation(p, 'uRgbControl'), s.rgbR ?? 1, s.rgbG ?? 1, s.rgbB ?? 1);
    gl.uniform1f(gl.getUniformLocation(p, 'uRedS'), s.redSharpen ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uBlueS'), s.blueSharpen ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uGreenS'), s.greenSharpen ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uYellowS'), s.yellowSharpen ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uOrangeS'), s.orangeSharpen ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uPinkS'), s.pinkSharpen ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uMasking'), s.masking ?? 0.15);
    gl.uniform1f(gl.getUniformLocation(p, 'uNoiseControl'), s.noiseControl ?? 0.25);
    gl.uniform1i(gl.getUniformLocation(p, 'uCompareActive'), compareActive ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uComparePos'), comparePos ?? 0.5);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _applyGlassPass(g, timeSec, srcIdx, dstIdx, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[dstIdx].fbo);
    gl.viewport(0, 0, w, h);
    const p = this.programs.glass;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[srcIdx].tex);
    gl.uniform1i(gl.getUniformLocation(p, 'uTex'), 0);
    gl.uniform2f(gl.getUniformLocation(p, 'uTexel'), 1 / w, 1 / h);
    gl.uniform1f(gl.getUniformLocation(p, 'uTime'), g.animated ? timeSec : 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uBlur'), g.blur ?? 0.35);
    gl.uniform1f(gl.getUniformLocation(p, 'uRefraction'), g.refraction ?? 0.45);
    gl.uniform1f(gl.getUniformLocation(p, 'uFrost'), g.frost ?? 0.2);
    const tint = hexToRgbNorm(g.overlayTint || '#7dd3fc');
    gl.uniform3f(gl.getUniformLocation(p, 'uOverlayTint'), tint[0], tint[1], tint[2]);
    gl.uniform1f(gl.getUniformLocation(p, 'uOverlayAlpha'), g.overlayAlpha ?? 0.15);
    gl.uniform1f(gl.getUniformLocation(p, 'uGlassBreak'), g.glassBreak ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, 'uReflection'), g.reflection ?? 0.35);
    gl.uniform1f(gl.getUniformLocation(p, 'uTransparency'), g.transparency ?? 0.85);
    gl.uniform1f(gl.getUniformLocation(p, 'uDistortion'), g.distortion ?? 0.4);
    gl.uniform1f(gl.getUniformLocation(p, 'uHighlight'), g.highlight ?? 0.45);
    gl.uniform1f(gl.getUniformLocation(p, 'uShadow'), g.shadow ?? 0.25);
    gl.uniform1f(gl.getUniformLocation(p, 'uAnimateSpeed'), g.animateSpeed ?? 0.5);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _applyEffectPass(fx, timeSec, srcIdx, dstIdx, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[dstIdx].fbo);
    gl.viewport(0, 0, w, h);
    const p = this.programs.effect;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos[srcIdx].tex);
    gl.uniform1i(gl.getUniformLocation(p, 'uTex'), 0);
    gl.uniform2f(gl.getUniformLocation(p, 'uTexel'), 1 / w, 1 / h);
    gl.uniform2f(gl.getUniformLocation(p, 'uRes'), w, h);
    gl.uniform1f(gl.getUniformLocation(p, 'uTime'), timeSec);
    gl.uniform1i(gl.getUniformLocation(p, 'uKernel'), fx.kernel || 1);
    gl.uniform1f(gl.getUniformLocation(p, 'uIntensity'), fx.intensity ?? 0.6);
    gl.uniform1f(gl.getUniformLocation(p, 'uP1'), fx.param1 ?? 0.5);
    gl.uniform1f(gl.getUniformLocation(p, 'uP2'), fx.param2 ?? 0.5);
    gl.uniform1f(gl.getUniformLocation(p, 'uP3'), fx.param3 ?? 0.5);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    const gl = this.gl;
    this.fbos.forEach(f => {
      gl.deleteFramebuffer(f.fbo);
      gl.deleteTexture(f.tex);
    });
    this.mediaTextures.forEach(t => gl.deleteTexture(t));
    this.lutTextures.forEach(t => gl.deleteTexture(t));
    if (this.curveTex) gl.deleteTexture(this.curveTex);
  }
}

export function getTargetDimensions(aspectRatio, scale = 1) {
  const spec = ASPECT_RATIOS[aspectRatio] || ASPECT_RATIOS['9:16'];
  // Keep aspect ratio exact while scaling down cleanly for preview performance
  const w = Math.max(120, Math.round((spec.width * scale) / 2) * 2);
  const h = Math.max(120, Math.round((spec.height * scale) / 2) * 2);
  return { width: w, height: h };
}
