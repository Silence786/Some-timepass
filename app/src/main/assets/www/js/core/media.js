// Media importer, thumbnail generator, Web Audio waveform extractor, and .cube 3D LUT parser

import { store, uid } from './state.js';
import { storage } from './storage.js';

let sharedAudioDecodeCtx = null;
function getDecodeCtx() {
  if (!sharedAudioDecodeCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) sharedAudioDecodeCtx = new AudioCtx();
  }
  return sharedAudioDecodeCtx;
}

export function classifyMime(file) {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (type.startsWith('video/') || /\.(mp4|webm|mov|mkv|m4v|3gp)$/.test(name)) return 'video';
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/.test(name)) return 'image';
  if (type.startsWith('audio/') || /\.(mp3|wav|ogg|aac|m4a|flac|opus)$/.test(name)) return 'audio';
  return 'unknown';
}

export async function importMediaFiles(fileList) {
  const files = Array.from(fileList || []);
  const imported = [];
  for (const file of files) {
    const kind = classifyMime(file);
    if (kind === 'unknown') continue;
    const asset = await processMediaFile(file, kind);
    if (asset) imported.push(asset);
  }
  return imported;
}

async function processMediaFile(file, kind) {
  const id = uid('med');
  const blob = file.slice(0, file.size, file.type || undefined);
  const objectUrl = URL.createObjectURL(blob);

  let duration = 5;
  let width = 1080;
  let height = 1080;
  let thumbDataUrl = null;
  let stripThumbs = [];
  let waveformPeaks = null;
  let element = null;
  let audioBuffer = null;

  try {
    if (kind === 'image') {
      const img = await loadImage(objectUrl);
      width = img.naturalWidth || img.width || 1080;
      height = img.naturalHeight || img.height || 1080;
      thumbDataUrl = renderThumbnail(img, width, height, 180);
      element = img;
    } else if (kind === 'video') {
      const videoMeta = await loadVideoWithThumbs(objectUrl);
      duration = videoMeta.duration || 5;
      width = videoMeta.width || 1280;
      height = videoMeta.height || 720;
      thumbDataUrl = videoMeta.thumbDataUrl;
      stripThumbs = videoMeta.stripThumbs;
      element = videoMeta.video;
      waveformPeaks = await tryDecodeWaveform(blob);
      audioBuffer = waveformPeaks ? await tryDecodeAudioBuffer(blob) : null;
    } else if (kind === 'audio') {
      const audioMeta = await loadAudioMeta(objectUrl, blob);
      duration = audioMeta.duration || 10;
      waveformPeaks = audioMeta.peaks;
      audioBuffer = audioMeta.audioBuffer;
      element = audioMeta.audioEl;
    }
  } catch (err) {
    console.warn('Media decode partial fallback for', file.name, err);
  }

  const record = {
    id,
    name: file.name || `Media_${id}`,
    kind,
    mimeType: file.type || '',
    size: file.size || 0,
    duration,
    width,
    height,
    blob,
    thumbDataUrl,
    stripThumbs,
    waveformPeaks,
  };

  await storage.saveMediaRecord(record);

  const runtimeAsset = {
    ...record,
    objectUrl,
    element,
    audioBuffer,
  };
  store.mediaAssets.set(id, runtimeAsset);
  if (store.project && !store.project.mediaIds.includes(id)) {
    store.project.mediaIds.push(id);
  }
  return runtimeAsset;
}

export async function hydrateProjectMedia(project) {
  if (!project?.mediaIds) return;
  for (const mediaId of project.mediaIds) {
    if (store.mediaAssets.has(mediaId)) continue;
    const rec = await storage.getMediaRecord(mediaId);
    if (!rec || !rec.blob) continue;
    const objectUrl = URL.createObjectURL(rec.blob);
    let element = null;
    let audioBuffer = null;
    try {
      if (rec.kind === 'image') {
        element = await loadImage(objectUrl);
      } else if (rec.kind === 'video') {
        element = createVideoElement(objectUrl);
        await waitVideoReady(element);
        audioBuffer = await tryDecodeAudioBuffer(rec.blob);
      } else if (rec.kind === 'audio') {
        element = new Audio(objectUrl);
        element.preload = 'auto';
        audioBuffer = await tryDecodeAudioBuffer(rec.blob);
      }
    } catch (e) {
      console.warn('Hydrate media warning:', mediaId, e);
    }
    store.mediaAssets.set(mediaId, {
      ...rec,
      objectUrl,
      element,
      audioBuffer,
    });
  }
}

export async function releaseUnusedMediaAsset(mediaId) {
  const asset = store.mediaAssets.get(mediaId);
  if (asset) {
    if (asset.objectUrl) URL.revokeObjectURL(asset.objectUrl);
    if (asset.element && asset.element.tagName === 'VIDEO') {
      asset.element.pause();
      asset.element.removeAttribute('src');
      asset.element.load();
    }
    store.mediaAssets.delete(mediaId);
  }
  await storage.deleteMediaRecord(mediaId);
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = url;
  });
}

function createVideoElement(url) {
  const v = document.createElement('video');
  v.crossOrigin = 'anonymous';
  v.playsInline = true;
  v.muted = true; // Audio handled cleanly via Web Audio API or controlled unmute
  v.preload = 'auto';
  v.src = url;
  return v;
}

function waitVideoReady(video) {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2) {
      resolve();
      return;
    }
    const timer = setTimeout(() => resolve(), 4000);
    video.onloadeddata = () => {
      clearTimeout(timer);
      resolve();
    };
    video.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Video metadata failed'));
    };
  });
}

async function loadVideoWithThumbs(url) {
  const video = createVideoElement(url);
  await waitVideoReady(video);
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 5;
  const width = video.videoWidth || 1280;
  const height = video.videoHeight || 720;

  const stripThumbs = [];
  const sampleCount = 4;
  for (let i = 0; i < sampleCount; i++) {
    const seekT = Math.min(duration - 0.05, (duration * i) / sampleCount);
    try {
      await seekVideo(video, Math.max(0, seekT));
      stripThumbs.push(renderThumbnail(video, width, height, 110));
    } catch {
      // ignore seek thumb error
    }
  }
  await seekVideo(video, 0).catch(() => {});
  return {
    video,
    duration,
    width,
    height,
    thumbDataUrl: stripThumbs[0] || null,
    stripThumbs,
  };
}

export function seekVideo(video, timeSec) {
  return new Promise((resolve) => {
    const target = Math.max(0, Math.min(video.duration || timeSec, timeSec));
    if (Math.abs((video.currentTime || 0) - target) < 0.025 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    setTimeout(finish, 350);
    try {
      video.currentTime = target;
    } catch {
      finish();
    }
  });
}

function renderThumbnail(source, srcW, srcH, maxDim = 160) {
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(24, Math.round(srcW * scale));
  const h = Math.max(24, Math.round(srcH * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(source, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.72);
}

async function tryDecodeAudioBuffer(blob) {
  try {
    const ctx = getDecodeCtx();
    if (!ctx) return null;
    const buf = await blob.arrayBuffer();
    return await ctx.decodeAudioData(buf);
  } catch {
    return null;
  }
}

async function tryDecodeWaveform(blob) {
  const audioBuffer = await tryDecodeAudioBuffer(blob);
  if (!audioBuffer) return null;
  return extractWaveformPeaks(audioBuffer, 96);
}

async function loadAudioMeta(url, blob) {
  const audioEl = new Audio(url);
  audioEl.preload = 'auto';
  const audioBuffer = await tryDecodeAudioBuffer(blob);
  let duration = audioBuffer?.duration || 0;
  if (!duration) {
    duration = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(10), 2500);
      audioEl.onloadedmetadata = () => {
        clearTimeout(t);
        resolve(Number.isFinite(audioEl.duration) ? audioEl.duration : 10);
      };
      audioEl.onerror = () => {
        clearTimeout(t);
        resolve(10);
      };
    });
  }
  const peaks = audioBuffer ? extractWaveformPeaks(audioBuffer, 120) : generateFlatFallbackPeaks(80);
  return { duration, peaks, audioBuffer, audioEl };
}

export function extractWaveformPeaks(audioBuffer, buckets = 100) {
  const ch = audioBuffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / buckets));
  const peaks = [];
  for (let i = 0; i < buckets; i++) {
    let max = 0;
    const start = i * step;
    const end = Math.min(ch.length, start + step);
    for (let j = start; j < end; j++) {
      const v = Math.abs(ch[j]);
      if (v > max) max = v;
    }
    peaks.push(Number(max.toFixed(3)));
  }
  return peaks;
}

function generateFlatFallbackPeaks(buckets) {
  return Array.from({ length: buckets }, () => 0.25);
}

// Parse .cube 3D LUT file into size + Float32Array RGBA atlas
export function parseCubeLUT(text, name = 'Custom LUT') {
  const lines = text.split(/\r?\n/);
  let size = 0;
  const entries = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('TITLE')) continue;
    if (line.startsWith('DOMAIN_MIN') || line.startsWith('DOMAIN_MAX')) continue;
    if (line.startsWith('LUT_3D_SIZE')) {
      size = parseInt(line.split(/\s+/)[1], 10);
      continue;
    }
    const parts = line.split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every(n => Number.isFinite(n))) {
      entries.push(parts[0], parts[1], parts[2]);
    }
  }
  if (!size || entries.length !== size * size * size * 3) {
    throw new Error('Invalid .cube 3D LUT file format');
  }
  // Pack 3D LUT (size x size x size) into a 2D texture atlas of width = size*size, height = size
  const rgba = new Uint8Array(size * size * size * 4);
  let idx = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const src = (b * size * size + g * size + r) * 3;
        const x = b * size + r;
        const y = g;
        const dst = (y * (size * size) + x) * 4;
        rgba[dst] = Math.max(0, Math.min(255, Math.round(entries[src] * 255)));
        rgba[dst + 1] = Math.max(0, Math.min(255, Math.round(entries[src + 1] * 255)));
        rgba[dst + 2] = Math.max(0, Math.min(255, Math.round(entries[src + 2] * 255)));
        rgba[dst + 3] = 255;
        idx++;
      }
    }
  }
  return {
    id: uid('lut'),
    name: name.replace(/\.cube$/i, ''),
    size,
    width: size * size,
    height: size,
    data: Array.from(rgba),
  };
}
