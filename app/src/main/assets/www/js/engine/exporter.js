// Real Image & Video Export Engine with 720p/1080p/4K support, MP4/WebM codec probing, Progress & Cancel, and chunked AndroidBridge saving

import { ASPECT_RATIOS, store } from '../core/state.js';
import { seekVideo } from '../core/media.js';
import { WebGLCompositor } from './webglRenderer.js';
import { audioEngine } from './audioEngine.js';

export const EXPORT_RESOLUTIONS = {
  '720p': 720,
  '1080p': 1080,
  '4k': 2160,
};

export function computeExportDimensions(aspectRatio, resKey) {
  const base = ASPECT_RATIOS[aspectRatio] || ASPECT_RATIOS['9:16'];
  const shortSideTarget = EXPORT_RESOLUTIONS[resKey] || 1080;
  const ratio = base.width / base.height;
  let w, h;
  if (ratio >= 1) {
    h = shortSideTarget;
    w = Math.round((h * ratio) / 2) * 2;
  } else {
    w = shortSideTarget;
    h = Math.round((w / ratio) / 2) * 2;
  }
  return { width: w, height: h };
}

export function probeSupportedVideoCodec(preferMp4 = true) {
  if (typeof MediaRecorder === 'undefined') return null;
  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4D401E,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
  ];
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const list = preferMp4 ? [...mp4Candidates, ...webmCandidates] : [...webmCandidates, ...mp4Candidates];
  for (const mime of list) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return {
          mimeType: mime,
          ext: mime.includes('mp4') ? 'mp4' : 'webm',
          isMp4: mime.includes('mp4'),
        };
      }
    } catch {
      // ignore unsupported query
    }
  }
  return null;
}

export async function saveBlobToDevice(blob, filename, mimeType, shareAfterSave = false) {
  if (window.AndroidBridge && typeof window.AndroidBridge.startExport === 'function') {
    const exportId = `exp_${Date.now()}`;
    const started = window.AndroidBridge.startExport(exportId, filename, mimeType);
    if (!started) throw new Error('Failed to initialize Android export file stream.');

    const buf = new Uint8Array(await blob.arrayBuffer());
    // Send in 192KB raw binary chunks (well under Android Binder 1MB limit)
    const CHUNK = 192 * 1024;
    for (let offset = 0; offset < buf.length; offset += CHUNK) {
      const slice = buf.subarray(offset, Math.min(buf.length, offset + CHUNK));
      const b64 = uint8ToBase64(slice);
      const ok = window.AndroidBridge.appendExportChunk(exportId, b64);
      if (!ok) throw new Error('Failed while writing export chunk to device storage.');
    }

    return new Promise((resolve, reject) => {
      window.__onAndroidExportDone = (jsonStr) => {
        window.__onAndroidExportDone = null;
        try {
          const res = JSON.parse(jsonStr);
          if (res.ok) resolve(res);
          else reject(new Error(res.error || 'Android export failed'));
        } catch (err) {
          reject(err);
        }
      };
      window.AndroidBridge.finishExport(exportId, !!shareAfterSave);
    });
  }

  // Standard Web Browser download fallback
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { ok: true, location: `Downloads/${filename}`, filename };
}

function uint8ToBase64(bytes) {
  let binary = '';
  const len = bytes.byteLength;
  const step = 0x8000;
  for (let i = 0; i < len; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(len, i + step)));
  }
  return btoa(binary);
}

export async function exportCurrentFrameImage({ project, timeSec, resolution = '1080p', format = 'png', share = false }) {
  const dims = computeExportDimensions(project.aspectRatio, resolution);
  const offCanvas = document.createElement('canvas');
  offCanvas.width = dims.width;
  offCanvas.height = dims.height;

  const compositor = new WebGLCompositor(offCanvas);
  try {
    // Ensure video elements are seeked to exact playhead before rendering
    for (const clip of project.clips) {
      if (clip.type === 'video' && timeSec >= clip.startTime && timeSec <= clip.startTime + clip.duration) {
        const asset = store.mediaAssets.get(clip.mediaId);
        if (asset?.element) {
          const localTime = (timeSec - clip.startTime) * (clip.speed || 1) + (clip.trimIn || 0);
          await seekVideo(asset.element, localTime);
        }
      }
    }
    compositor.renderFrame(project, timeSec, dims.width, dims.height);

    const mime = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
    const blob = await new Promise((resolve, reject) => {
      offCanvas.toBlob(
        b => (b ? resolve(b) : reject(new Error('Image encoding returned empty blob'))),
        mime,
        0.95
      );
    });

    const safeName = (project.name || 'silent_motion').replace(/[^a-z0-9_-]+/gi, '_');
    const filename = `${safeName}_frame_${Date.now()}.${format === 'jpeg' ? 'jpg' : format}`;
    return await saveBlobToDevice(blob, filename, mime, share);
  } finally {
    compositor.dispose();
  }
}

export async function exportTimelineVideo({
  project,
  resolution = '1080p',
  fps = 30,
  preferMp4 = true,
  share = false,
  signal,
  onProgress,
}) {
  const codec = probeSupportedVideoCodec(preferMp4);
  if (!codec) {
    throw new Error('This device/browser does not support MediaRecorder video encoding.');
  }

  const totalDur = Math.max(0.5, store.getTimelineDuration());
  const dims = computeExportDimensions(project.aspectRatio, resolution);

  const offCanvas = document.createElement('canvas');
  offCanvas.width = dims.width;
  offCanvas.height = dims.height;
  if (typeof offCanvas.captureStream !== 'function') {
    throw new Error('Canvas captureStream() is not supported on this device.');
  }

  const compositor = new WebGLCompositor(offCanvas);
  const videoStream = offCanvas.captureStream(fps);
  const combinedTracks = [...videoStream.getVideoTracks()];

  // Mix Web Audio tracks into export stream
  const audioDest = audioEngine.createExportDestination();
  if (audioDest && audioDest.stream.getAudioTracks().length > 0) {
    combinedTracks.push(...audioDest.stream.getAudioTracks());
  }

  const mixedStream = new MediaStream(combinedTracks);
  const bitrate = resolution === '4k' ? 18_000_000 : resolution === '1080p' ? 8_000_000 : 4_500_000;

  let recorder;
  try {
    recorder = new MediaRecorder(mixedStream, {
      mimeType: codec.mimeType,
      videoBitsPerSecond: bitrate,
    });
  } catch (err) {
    compositor.dispose();
    throw new Error(`Failed to initialize video encoder (${codec.mimeType}): ${err.message}`);
  }

  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stoppedPromise = new Promise((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = (e) => reject(e.error || new Error('MediaRecorder encoding error'));
  });

  try {
    // Pause live preview playback if running
    store.isPlaying = false;
    audioEngine.stopAll();

    // Schedule full timeline audio into export audio destination
    if (audioDest) {
      audioEngine.schedulePlayback(project, 0, audioDest);
    }

    recorder.start(250);

    const frameIntervalMs = 1000 / fps;
    const totalFrames = Math.ceil(totalDur * fps);
    const startWall = performance.now();

    for (let f = 0; f <= totalFrames; f++) {
      if (signal?.aborted) {
        throw new DOMException('Export cancelled by user', 'AbortError');
      }
      const t = Math.min(totalDur, f / fps);

      // Sync video clip elements to timeline time t
      for (const clip of project.clips) {
        if (clip.type === 'video' && t >= clip.startTime && t <= clip.startTime + clip.duration) {
          const asset = store.mediaAssets.get(clip.mediaId);
          if (asset?.element) {
            const mediaT = (t - clip.startTime) * (clip.speed || 1) + (clip.trimIn || 0);
            await seekVideo(asset.element, mediaT);
          }
        }
      }

      compositor.renderFrame(project, t, dims.width, dims.height);
      const pct = Math.min(99, Math.round((f / Math.max(1, totalFrames)) * 100));
      onProgress?.({ percent: pct, currentFrame: f, totalFrames, elapsedMs: performance.now() - startWall });

      // Pace frames accurately for MediaRecorder timestamps
      const targetWall = startWall + (f + 1) * frameIntervalMs;
      const waitMs = targetWall - performance.now();
      if (waitMs > 2) {
        await new Promise(r => setTimeout(r, Math.min(waitMs, 80)));
      } else {
        await new Promise(r => setTimeout(r, 0));
      }
    }

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await stoppedPromise;

    if (signal?.aborted) {
      throw new DOMException('Export cancelled by user', 'AbortError');
    }

    const blob = new Blob(chunks, { type: codec.mimeType });
    if (blob.size < 64) {
      throw new Error('Encoded video output was empty.');
    }

    onProgress?.({ percent: 100, status: 'Saving to device...' });
    const safeName = (project.name || 'silent_motion').replace(/[^a-z0-9_-]+/gi, '_');
    const filename = `${safeName}_${resolution}_${fps}fps.${codec.ext}`;
    const result = await saveBlobToDevice(blob, filename, codec.mimeType, share);
    return { ...result, codec: codec.mimeType, ext: codec.ext, sizeBytes: blob.size };
  } finally {
    audioEngine.stopAll();
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch {}
    }
    mixedStream.getTracks().forEach(t => { try { t.stop(); } catch {} });
    compositor.dispose();
  }
}
