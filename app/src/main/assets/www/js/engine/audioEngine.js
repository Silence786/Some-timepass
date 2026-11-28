// Web Audio API Multitrack Audio Engine with Fade Envelopes, EQ, Echo, Reverb & Export Stream Routing

import { store } from '../core/state.js';

class AudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.activeNodes = [];
    this.reverbBuffer = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;
      this.masterGain.connect(this.ctx.destination);
      this.reverbBuffer = this._createImpulseResponse(1.6, 2.5);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _createImpulseResponse(duration = 1.5, decay = 2.4) {
    const rate = this.ctx.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = this.ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  stopAll() {
    for (const node of this.activeNodes) {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeNodes = [];
  }

  schedulePlayback(project, fromTime, destinationNode = null) {
    const ctx = this.ensureContext();
    if (!ctx || !project) return;
    this.stopAll();

    const dest = destinationNode || this.masterGain;
    const now = ctx.currentTime + 0.02;

    for (const clip of project.clips) {
      if (clip.type !== 'audio' && clip.type !== 'video') continue;
      if (clip.muted || (clip.volume ?? 1) <= 0.001) continue;
      const trk = project.tracks.find(t => t.id === clip.trackId);
      if (trk?.muted) continue;

      const asset = store.mediaAssets.get(clip.mediaId);
      if (!asset?.audioBuffer) continue;

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= fromTime) continue;

      const speed = Math.max(0.25, Math.min(4.0, clip.speed || 1));
      const delay = Math.max(0, clip.startTime - fromTime);
      const offsetIntoClip = Math.max(0, fromTime - clip.startTime);
      const bufferOffset = Math.max(0, (clip.trimIn || 0) + offsetIntoClip * speed);
      const remainingTimelineDur = clip.duration - offsetIntoClip;
      if (remainingTimelineDur <= 0.01) continue;
      if (bufferOffset >= asset.audioBuffer.duration) continue;

      const source = ctx.createBufferSource();
      source.buffer = asset.audioBuffer;
      source.playbackRate.value = speed;

      // Gain + Fade In / Fade Out envelope
      const gainNode = ctx.createGain();
      const targetVol = Math.max(0, Math.min(2, clip.volume ?? 1));
      const startAt = now + delay;
      const endAt = startAt + remainingTimelineDur;

      const fadeIn = Math.max(0, Math.min(clip.duration * 0.5, clip.fadeIn || 0));
      const fadeOut = Math.max(0, Math.min(clip.duration * 0.5, clip.fadeOut || 0));

      if (fadeIn > 0.02 && offsetIntoClip < fadeIn) {
        const currentFadeRatio = offsetIntoClip / fadeIn;
        gainNode.gain.setValueAtTime(targetVol * currentFadeRatio, startAt);
        gainNode.gain.linearRampToValueAtTime(targetVol, startAt + (fadeIn - offsetIntoClip));
      } else {
        gainNode.gain.setValueAtTime(targetVol, startAt);
      }

      if (fadeOut > 0.02) {
        const fadeOutStartTimeline = clip.duration - fadeOut;
        const fadeOutStartAt = startAt + Math.max(0, fadeOutStartTimeline - offsetIntoClip);
        if (fadeOutStartAt < endAt) {
          gainNode.gain.setValueAtTime(targetVol, fadeOutStartAt);
          gainNode.gain.linearRampToValueAtTime(0.0001, endAt);
        }
      }

      // Audio Effects Chain: LowShelf EQ -> HighShelf EQ -> Echo/Reverb parallel mix
      const fx = clip.audioFx || {};
      const lowFilter = ctx.createBiquadFilter();
      lowFilter.type = 'lowshelf';
      lowFilter.frequency.value = 180;
      lowFilter.gain.value = fx.eqLow || 0;

      const highFilter = ctx.createBiquadFilter();
      highFilter.type = 'highshelf';
      highFilter.frequency.value = 4200;
      highFilter.gain.value = fx.eqHigh || 0;

      source.connect(lowFilter);
      lowFilter.connect(highFilter);
      highFilter.connect(gainNode);
      gainNode.connect(dest);

      // Optional Echo
      if ((fx.echoMix || 0) > 0.02) {
        const delayNode = ctx.createDelay(1.0);
        delayNode.delayTime.value = 0.26;
        const feedback = ctx.createGain();
        feedback.gain.value = 0.32;
        const echoWet = ctx.createGain();
        echoWet.gain.value = fx.echoMix * 0.7;
        gainNode.connect(delayNode);
        delayNode.connect(feedback);
        feedback.connect(delayNode);
        delayNode.connect(echoWet);
        echoWet.connect(dest);
      }

      // Optional Reverb
      if ((fx.reverbMix || 0) > 0.02 && this.reverbBuffer) {
        const convolver = ctx.createConvolver();
        convolver.buffer = this.reverbBuffer;
        const revWet = ctx.createGain();
        revWet.gain.value = fx.reverbMix * 0.85;
        gainNode.connect(convolver);
        convolver.connect(revWet);
        revWet.connect(dest);
      }

      const maxSourceDur = Math.min(
        remainingTimelineDur * speed,
        Math.max(0.01, asset.audioBuffer.duration - bufferOffset)
      );
      source.start(startAt, bufferOffset, maxSourceDur);
      this.activeNodes.push(source);
    }
  }

  createExportDestination() {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    return ctx.createMediaStreamDestination();
  }
}

export const audioEngine = new AudioEngine();
