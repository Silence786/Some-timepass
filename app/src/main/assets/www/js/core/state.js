// Central reactive state store with Undo/Redo & clean factories

export const ASPECT_RATIOS = {
  '9:16': { label: '9:16 Vertical', width: 1080, height: 1920 },
  '16:9': { label: '16:9 Widescreen', width: 1920, height: 1080 },
  '1:1': { label: '1:1 Square', width: 1080, height: 1080 },
  '4:5': { label: '4:5 Portrait', width: 1080, height: 1350 },
};

export function uid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function defaultColorGrading() {
  return {
    exposure: 0,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    vibrance: 0,
    gamma: 1.0,
    wheels: {
      shadows: { x: 0, y: 0 },
      midtones: { x: 0, y: 0 },
      highlights: { x: 0, y: 0 },
    },
    curves: {
      master: [[0, 0], [0.5, 0.5], [1, 1]],
      r: [[0, 0], [0.5, 0.5], [1, 1]],
      g: [[0, 0], [0.5, 0.5], [1, 1]],
      b: [[0, 0], [0.5, 0.5], [1, 1]],
    },
    lutId: null,
    lutName: 'None',
    lutStrength: 1.0,
  };
}

export function defaultSharpen() {
  return {
    enabled: false,
    intensity: 0.45,
    structure: 0.25,
    fineDetails: 0.35,
    texture: 0.2,
    edgeEnhance: 0.3,
    colorSharpen: 0.15,
    rgbR: 1.0,
    rgbG: 1.0,
    rgbB: 1.0,
    redSharpen: 0.0,
    blueSharpen: 0.0,
    greenSharpen: 0.0,
    yellowSharpen: 0.0,
    orangeSharpen: 0.0,
    pinkSharpen: 0.0,
    masking: 0.15,
    noiseControl: 0.25,
  };
}

export function defaultGlass() {
  return {
    enabled: false,
    blur: 0.35,
    refraction: 0.45,
    frost: 0.2,
    overlayAlpha: 0.15,
    overlayTint: '#7dd3fc',
    glassBreak: 0.0,
    reflection: 0.35,
    transparency: 0.85,
    distortion: 0.4,
    highlight: 0.45,
    shadow: 0.25,
    animated: true,
    animateSpeed: 0.5,
  };
}

export function createDefaultTracks() {
  return [
    { id: 'trk_text', name: 'Text', type: 'text', muted: false, locked: false },
    { id: 'trk_overlay', name: 'Overlay', type: 'overlay', muted: false, locked: false },
    { id: 'trk_image', name: 'Image', type: 'image', muted: false, locked: false },
    { id: 'trk_video', name: 'Video', type: 'video', muted: false, locked: false },
    { id: 'trk_audio_1', name: 'Audio 1', type: 'audio', muted: false, locked: false },
    { id: 'trk_audio_2', name: 'Audio 2', type: 'audio', muted: false, locked: false },
  ];
}

export function createNewProject({ name = 'Untitled Motion', aspectRatio = '9:16', fps = 30 } = {}) {
  const now = Date.now();
  return {
    id: uid('proj'),
    name,
    aspectRatio,
    fps,
    bgColor: '#05070c',
    createdAt: now,
    updatedAt: now,
    mediaIds: [],
    tracks: createDefaultTracks(),
    clips: [],
    thumbnailDataUrl: null,
  };
}

export function createClip({
  trackId,
  mediaId = null,
  type = 'video',
  name = 'Clip',
  startTime = 0,
  duration = 5,
  mediaDuration = 5,
  textData = null,
}) {
  return {
    id: uid('clip'),
    trackId,
    mediaId,
    type,
    name,
    startTime: Math.max(0, startTime),
    duration: Math.max(0.2, duration),
    trimIn: 0,
    trimOut: Math.max(0.2, duration),
    mediaDuration: Math.max(0.2, mediaDuration),
    speed: 1.0,
    volume: 1.0,
    muted: false,
    fadeIn: 0.0,
    fadeOut: 0.0,
    audioFx: {
      eqLow: 0,
      eqHigh: 0,
      echoMix: 0,
      reverbMix: 0,
    },
    transform: {
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
      opacity: 1,
      anchorX: 0.5,
      anchorY: 0.5,
    },
    keyframes: {
      x: [],
      y: [],
      scale: [],
      rotation: [],
      opacity: [],
    },
    motionBlur: 0,
    blendMode: 'normal',
    mask: {
      type: 'none',
      feather: 0.08,
      invert: false,
      scale: 0.75,
      x: 0.5,
      y: 0.5,
    },
    textData: textData || (type === 'text'
      ? {
          text: 'SILENT MOTION',
          fontFamily: 'sans-serif',
          fontSize: 64,
          color: '#FFFFFF',
          strokeColor: '#00E5FF',
          strokeWidth: 2,
          shadowBlur: 12,
          bgColor: 'transparent',
          align: 'center',
          bold: true,
        }
      : null),
    color: defaultColorGrading(),
    sharpen: defaultSharpen(),
    glass: defaultGlass(),
    effects: [],
  };
}

class StudioStore {
  constructor() {
    this.project = null;
    this.mediaAssets = new Map(); // mediaId -> asset metadata + runtime handles
    this.luts = new Map(); // lutId -> parsed LUT object
    this.customPresets = [];
    this.selectedClipId = null;
    this.playhead = 0;
    this.isPlaying = false;
    this.loopPlayback = true;
    this.snapEnabled = true;
    this.pixelsPerSecond = 64;
    this.activeTool = null;
    this.compareWipe = { active: false, position: 0.5 };
    this.settings = {
      previewQuality: 0.75,
      autosaveInterval: 15000,
      snapEnabled: true,
      hapticsEnabled: true,
      safeGuides: false,
    };
    this.history = [];
    this.historyIndex = -1;
    this.maxHistory = 50;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event = 'state') {
    for (const fn of this.listeners) {
      try {
        fn(event, this);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  setProject(proj, resetHistory = true) {
    this.project = proj;
    this.selectedClipId = proj?.clips?.[0]?.id || null;
    this.playhead = 0;
    this.isPlaying = false;
    if (resetHistory) {
      this.history = [deepClone(proj)];
      this.historyIndex = 0;
    }
    this.emit('project');
  }

  commitSnapshot(label = 'edit') {
    if (!this.project) return;
    this.project.updatedAt = Date.now();
    const snap = deepClone(this.project);
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push(snap);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    } else {
      this.historyIndex++;
    }
    this.emit(label);
  }

  canUndo() {
    return this.historyIndex > 0;
  }

  canRedo() {
    return this.historyIndex >= 0 && this.historyIndex < this.history.length - 1;
  }

  undo() {
    if (!this.canUndo()) return false;
    this.historyIndex--;
    this.project = deepClone(this.history[this.historyIndex]);
    if (this.selectedClipId && !this.project.clips.some(c => c.id === this.selectedClipId)) {
      this.selectedClipId = this.project.clips[0]?.id || null;
    }
    this.emit('undo');
    return true;
  }

  redo() {
    if (!this.canRedo()) return false;
    this.historyIndex++;
    this.project = deepClone(this.history[this.historyIndex]);
    if (this.selectedClipId && !this.project.clips.some(c => c.id === this.selectedClipId)) {
      this.selectedClipId = this.project.clips[0]?.id || null;
    }
    this.emit('redo');
    return true;
  }

  getSelectedClip() {
    if (!this.project || !this.selectedClipId) return null;
    return this.project.clips.find(c => c.id === this.selectedClipId) || null;
  }

  getTimelineDuration() {
    if (!this.project || !this.project.clips.length) return 10;
    let maxEnd = 4;
    for (const c of this.project.clips) {
      maxEnd = Math.max(maxEnd, c.startTime + c.duration);
    }
    return maxEnd;
  }
}

export const store = new StudioStore();
