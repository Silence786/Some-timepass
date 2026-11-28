// Interactive Multitrack Timeline: Drag/Reorder, Dual-Side Trim, Split, Duplicate, Snap, Waveforms, Keyframe Diamonds

import { store, deepClone, uid } from '../core/state.js';

export function triggerHaptic(kind = 'tick') {
  if (!store.settings.hapticsEnabled) return;
  try {
    if (window.AndroidBridge?.haptic) {
      window.AndroidBridge.haptic(kind);
    } else if (navigator.vibrate) {
      navigator.vibrate(kind === 'heavy' ? 18 : 8);
    }
  } catch {
    // ignore
  }
}

export class TimelineController {
  constructor({ onSeek, onToast, onOpenTool }) {
    this.onSeek = onSeek;
    this.onToast = onToast;
    this.onOpenTool = onOpenTool;

    this.rulerScroll = document.getElementById('timeline-ruler-scroll');
    this.rulerCanvas = document.getElementById('timeline-ruler-canvas');
    this.headersEl = document.getElementById('timeline-track-headers');
    this.tracksScroll = document.getElementById('timeline-tracks-scroll');
    this.tracksCanvas = document.getElementById('timeline-tracks-canvas');
    this.playheadEl = document.getElementById('playhead-line');
    this.actionStrip = document.getElementById('clip-action-strip');

    this._bindEvents();
  }

  _bindEvents() {
    // Sync horizontal scroll between tracks and ruler, vertical scroll with track headers
    this.tracksScroll.addEventListener('scroll', () => {
      this.headersEl.scrollTop = this.tracksScroll.scrollTop;
      this.drawRuler();
      this.updatePlayheadPosition();
    });

    // Ruler scrub
    let scrubbing = false;
    const seekFromPointer = (clientX) => {
      const rect = this.rulerScroll.getBoundingClientRect();
      const x = clientX - rect.left + this.tracksScroll.scrollLeft;
      const t = Math.max(0, x / store.pixelsPerSecond);
      this.onSeek(t);
    };
    this.rulerScroll.addEventListener('pointerdown', (e) => {
      scrubbing = true;
      this.rulerScroll.setPointerCapture(e.pointerId);
      seekFromPointer(e.clientX);
    });
    this.rulerScroll.addEventListener('pointermove', (e) => {
      if (scrubbing) seekFromPointer(e.clientX);
    });
    this.rulerScroll.addEventListener('pointerup', () => { scrubbing = false; });
    this.rulerScroll.addEventListener('pointercancel', () => { scrubbing = false; });

    // Clip quick action pills
    this.actionStrip.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-clip-act]');
      if (!btn) return;
      this.handleClipAction(btn.dataset.clipAct);
    });
  }

  handleClipAction(action) {
    const clip = store.getSelectedClip();
    if (!clip || !store.project) return;

    if (action === 'split') {
      const t = store.playhead;
      if (t <= clip.startTime + 0.1 || t >= clip.startTime + clip.duration - 0.1) {
        this.onToast('Move playhead inside the selected clip to split it.', 'error');
        return;
      }
      const splitOffset = t - clip.startTime;
      const rightClip = deepClone(clip);
      rightClip.id = uid('clip');
      rightClip.startTime = t;
      rightClip.duration = clip.duration - splitOffset;
      rightClip.trimIn = (clip.trimIn || 0) + splitOffset * (clip.speed || 1);

      clip.duration = splitOffset;
      clip.trimOut = clip.trimIn + splitOffset * (clip.speed || 1);

      // Shift keyframes for right clip
      for (const prop of Object.keys(rightClip.keyframes || {})) {
        rightClip.keyframes[prop] = (rightClip.keyframes[prop] || [])
          .filter(k => k.time >= splitOffset)
          .map(k => ({ ...k, id: uid('kf'), time: Number((k.time - splitOffset).toFixed(3)) }));
        clip.keyframes[prop] = (clip.keyframes[prop] || []).filter(k => k.time <= splitOffset);
      }

      store.project.clips.push(rightClip);
      store.selectedClipId = rightClip.id;
      store.commitSnapshot('split');
      triggerHaptic('select');
      this.onToast('Clip split at playhead', 'success');
    } else if (action === 'duplicate') {
      const copy = deepClone(clip);
      copy.id = uid('clip');
      copy.name = `${clip.name} (Copy)`;
      copy.startTime = clip.startTime + clip.duration;
      store.project.clips.push(copy);
      store.selectedClipId = copy.id;
      store.commitSnapshot('duplicate');
      triggerHaptic('select');
    } else if (action === 'delete') {
      store.project.clips = store.project.clips.filter(c => c.id !== clip.id);
      store.selectedClipId = store.project.clips[0]?.id || null;
      store.commitSnapshot('delete');
      triggerHaptic('heavy');
    } else if (action === 'layer-up' || action === 'layer-down') {
      const idx = store.project.tracks.findIndex(t => t.id === clip.trackId);
      const nextIdx = action === 'layer-up' ? idx - 1 : idx + 1;
      if (nextIdx >= 0 && nextIdx < store.project.tracks.length) {
        const targetTrack = store.project.tracks[nextIdx];
        if ((clip.type === 'audio') === (targetTrack.type === 'audio')) {
          clip.trackId = targetTrack.id;
          store.commitSnapshot('reorder');
          triggerHaptic('tick');
        } else {
          this.onToast('Audio and visual tracks cannot be mixed.', 'error');
        }
      }
    } else if (action === 'speed') {
      this.onOpenTool('speed');
    } else if (action === 'keyframe') {
      this.onOpenTool('motion');
    }
  }

  render() {
    const project = store.project;
    if (!project) return;

    const totalDur = Math.max(12, store.getTimelineDuration() + 6);
    const totalPx = Math.max(this.tracksScroll.clientWidth || 360, totalDur * store.pixelsPerSecond);
    this.tracksCanvas.style.width = `${totalPx}px`;

    // Render Track Headers
    this.headersEl.innerHTML = '';
    for (const trk of project.tracks) {
      const hdr = document.createElement('div');
      hdr.className = 'track-hdr';
      hdr.innerHTML = `
        <div class="track-hdr-tag">
          <span>${trk.name}</span>
          <small>${trk.type.toUpperCase()}</small>
        </div>
        <button class="track-mute-btn ${trk.muted ? 'muted' : ''}" title="Mute Track">${trk.muted ? 'M' : '🔊'}</button>
      `;
      hdr.querySelector('.track-mute-btn').addEventListener('click', () => {
        trk.muted = !trk.muted;
        store.commitSnapshot('track-mute');
      });
      this.headersEl.appendChild(hdr);
    }

    // Render Lanes & Clips
    this.tracksCanvas.innerHTML = '';
    for (const trk of project.tracks) {
      const lane = document.createElement('div');
      lane.className = 'timeline-lane';
      lane.dataset.trackId = trk.id;

      lane.addEventListener('click', (e) => {
        if (e.target === lane) {
          const rect = lane.getBoundingClientRect();
          const x = e.clientX - rect.left;
          this.onSeek(Math.max(0, x / store.pixelsPerSecond));
        }
      });

      const laneClips = project.clips.filter(c => c.trackId === trk.id);
      for (const clip of laneClips) {
        lane.appendChild(this._createClipElement(clip));
      }

      this.tracksCanvas.appendChild(lane);
    }

    this.actionStrip.classList.toggle('hidden', !store.getSelectedClip());
    this.drawRuler();
    this.updatePlayheadPosition();
  }

  _createClipElement(clip) {
    const el = document.createElement('div');
    el.className = `clip-block type-${clip.type} ${clip.id === store.selectedClipId ? 'selected' : ''}`;
    const leftPx = clip.startTime * store.pixelsPerSecond;
    const widthPx = Math.max(24, clip.duration * store.pixelsPerSecond);
    el.style.left = `${leftPx}px`;
    el.style.width = `${widthPx}px`;

    const asset = clip.mediaId ? store.mediaAssets.get(clip.mediaId) : null;
    if (asset?.thumbDataUrl && (clip.type === 'video' || clip.type === 'image' || clip.type === 'overlay')) {
      const bg = document.createElement('div');
      bg.className = 'clip-thumb-bg';
      bg.style.backgroundImage = `url("${asset.thumbDataUrl}")`;
      el.appendChild(bg);
    }

    if (asset?.waveformPeaks && (clip.type === 'audio' || clip.type === 'video')) {
      const wf = document.createElement('canvas');
      wf.className = 'clip-waveform-canvas';
      wf.width = Math.min(600, Math.max(40, Math.round(widthPx)));
      wf.height = 34;
      this._drawWaveform(wf, asset.waveformPeaks, clip.type === 'audio' ? '#a7f3d0' : 'rgba(255,255,255,0.45)');
      el.appendChild(wf);
    }

    const label = document.createElement('span');
    label.className = 'clip-label';
    label.textContent = clip.type === 'text' ? (clip.textData?.text || clip.name) : clip.name;
    el.appendChild(label);

    // Keyframe diamonds
    const kfTimes = new Set();
    Object.values(clip.keyframes || {}).forEach(arr => (arr || []).forEach(k => kfTimes.add(k.time)));
    if (kfTimes.size > 0) {
      const kfRow = document.createElement('div');
      kfRow.className = 'clip-kf-dots';
      kfTimes.forEach(kt => {
        const d = document.createElement('span');
        d.className = 'kf-diamond';
        d.style.left = `${Math.max(4, Math.min(widthPx - 4, kt * store.pixelsPerSecond))}px`;
        kfRow.appendChild(d);
      });
      el.appendChild(kfRow);
    }

    // Dual Trim Handles
    const leftHandle = document.createElement('div');
    leftHandle.className = 'trim-handle left';
    const rightHandle = document.createElement('div');
    rightHandle.className = 'trim-handle right';
    el.appendChild(leftHandle);
    el.appendChild(rightHandle);

    // Pointer interaction: Move or Trim
    let mode = null;
    let startX = 0;
    let startY = 0;
    let origStart = 0;
    let origDur = 0;
    let origTrimIn = 0;
    let origTrackId = clip.trackId;
    let moved = false;

    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (store.selectedClipId !== clip.id) {
        store.selectedClipId = clip.id;
        store.emit('select');
      }
      startX = e.clientX;
      startY = e.clientY;
      origStart = clip.startTime;
      origDur = clip.duration;
      origTrimIn = clip.trimIn || 0;
      origTrackId = clip.trackId;
      moved = false;

      if (e.target === leftHandle) mode = 'trim-left';
      else if (e.target === rightHandle) mode = 'trim-right';
      else mode = 'move';

      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (!mode) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      const dt = dx / store.pixelsPerSecond;

      if (mode === 'move') {
        let nextStart = Math.max(0, origStart + dt);
        nextStart = this._applySnap(nextStart, clip.id, clip.duration);
        clip.startTime = Number(nextStart.toFixed(3));
        el.style.left = `${clip.startTime * store.pixelsPerSecond}px`;

        // Vertical lane switching if dragged >= 34px vertically
        const laneShift = Math.round(dy / 44);
        if (laneShift !== 0) {
          const tracks = store.project.tracks;
          const origIdx = tracks.findIndex(t => t.id === origTrackId);
          const targetIdx = Math.max(0, Math.min(tracks.length - 1, origIdx + laneShift));
          const targetTrack = tracks[targetIdx];
          if ((clip.type === 'audio') === (targetTrack.type === 'audio')) {
            clip.trackId = targetTrack.id;
          }
        }
        store.emit('preview-frame');
      } else if (mode === 'trim-left') {
        const maxShift = origDur - 0.2;
        let shift = Math.min(maxShift, Math.max(-origStart, dt));
        if (clip.type === 'video' || clip.type === 'audio') {
          shift = Math.max(-origTrimIn / (clip.speed || 1), shift);
        }
        clip.startTime = Number((origStart + shift).toFixed(3));
        clip.duration = Number((origDur - shift).toFixed(3));
        clip.trimIn = Number((origTrimIn + shift * (clip.speed || 1)).toFixed(3));
        el.style.left = `${clip.startTime * store.pixelsPerSecond}px`;
        el.style.width = `${Math.max(24, clip.duration * store.pixelsPerSecond)}px`;
        store.emit('preview-frame');
      } else if (mode === 'trim-right') {
        let nextDur = Math.max(0.2, origDur + dt);
        if (clip.type === 'video' || clip.type === 'audio') {
          const maxSourceDur = Math.max(0.2, (clip.mediaDuration - (clip.trimIn || 0)) / (clip.speed || 1));
          nextDur = Math.min(maxSourceDur, nextDur);
        }
        clip.duration = Number(nextDur.toFixed(3));
        clip.trimOut = Number(((clip.trimIn || 0) + clip.duration * (clip.speed || 1)).toFixed(3));
        el.style.width = `${Math.max(24, clip.duration * store.pixelsPerSecond)}px`;
        store.emit('preview-frame');
      }
    });

    const endDrag = () => {
      if (!mode) return;
      mode = null;
      if (moved) {
        store.commitSnapshot('timeline-edit');
      }
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);

    return el;
  }

  _applySnap(candidateStart, selfClipId, selfDur) {
    if (!store.snapEnabled) return candidateStart;
    const threshold = 10 / store.pixelsPerSecond;
    const targets = [0, store.playhead];
    for (const c of store.project.clips) {
      if (c.id === selfClipId) continue;
      targets.push(c.startTime, c.startTime + c.duration);
    }
    for (const t of targets) {
      if (Math.abs(candidateStart - t) < threshold) {
        triggerHaptic('tick');
        return t;
      }
      if (Math.abs(candidateStart + selfDur - t) < threshold) {
        triggerHaptic('tick');
        return Math.max(0, t - selfDur);
      }
    }
    return candidateStart;
  }

  _drawWaveform(canvas, peaks, color) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;
    const barW = Math.max(1.5, w / peaks.length);
    for (let i = 0; i < peaks.length; i++) {
      const amp = Math.max(0.08, peaks[i]);
      const barH = amp * (h - 6);
      const x = (i / peaks.length) * w;
      ctx.fillRect(x, (h - barH) / 2, Math.max(1, barW - 1), barH);
    }
  }

  drawRuler() {
    const w = this.rulerScroll.clientWidth || 320;
    const h = 24;
    if (this.rulerCanvas.width !== w || this.rulerCanvas.height !== h) {
      this.rulerCanvas.width = w;
      this.rulerCanvas.height = h;
    }
    const ctx = this.rulerCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    const pps = store.pixelsPerSecond;
    const scrollX = this.tracksScroll.scrollLeft || 0;
    const stepSec = pps >= 90 ? 0.5 : pps >= 45 ? 1 : 2;
    const startSec = Math.floor(scrollX / pps / stepSec) * stepSec;
    const endSec = Math.ceil((scrollX + w) / pps) + stepSec;

    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.fillStyle = '#98a4be';
    ctx.font = '10px ui-monospace, monospace';

    for (let s = startSec; s <= endSec; s += stepSec * 0.5) {
      const x = Math.round(s * pps - scrollX) + 0.5;
      if (x < -20 || x > w + 20) continue;
      const isMajor = Math.abs(s % stepSec) < 0.01;
      ctx.beginPath();
      ctx.moveTo(x, isMajor ? 8 : 15);
      ctx.lineTo(x, h);
      ctx.stroke();
      if (isMajor) {
        const mins = Math.floor(s / 60);
        const secs = (s % 60).toFixed(stepSec < 1 ? 1 : 0).padStart(stepSec < 1 ? 4 : 2, '0');
        ctx.fillText(`${mins}:${secs}`, x + 3, 12);
      }
    }
  }

  updatePlayheadPosition() {
    const scrollX = this.tracksScroll.scrollLeft || 0;
    const x = 68 + store.playhead * store.pixelsPerSecond - scrollX;
    if (x < 68) {
      this.playheadEl.style.display = 'none';
    } else {
      this.playheadEl.style.display = 'block';
      this.playheadEl.style.left = `${x}px`;
    }
  }
}
