// Keyframe interpolation, Cubic Bezier solver, Motion Blur velocity, and Preset Animations

import { uid } from '../core/state.js';

export const EASING_PRESETS = {
  linear: [0, 0, 1, 1],
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
  snap: [0.16, 1, 0.3, 1],
  overshoot: [0.34, 1.56, 0.64, 1],
  dramatic: [0.85, 0, 0.15, 1],
};

// Solve cubic bezier y(t) for x(t) = u
export function sampleCubicBezier(u, p1x, p1y, p2x, p2y) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (p1x === p1y && p2x === p2y) return u;

  // Newton-Raphson then bisection fallback
  let t = u;
  for (let i = 0; i < 6; i++) {
    const x = bezierComponent(t, p1x, p2x) - u;
    const dx = bezierDerivative(t, p1x, p2x);
    if (Math.abs(x) < 1e-4) break;
    if (Math.abs(dx) < 1e-5) break;
    t -= x / dx;
  }
  t = Math.max(0, Math.min(1, t));
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 8; i++) {
    const x = bezierComponent(t, p1x, p2x);
    if (Math.abs(x - u) < 1e-4) break;
    if (x < u) lo = t;
    else hi = t;
    t = 0.5 * (lo + hi);
  }
  return bezierComponent(t, p1y, p2y);
}

function bezierComponent(t, p1, p2) {
  const mt = 1 - t;
  return 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t;
}

function bezierDerivative(t, p1, p2) {
  const mt = 1 - t;
  return 3 * mt * mt * p1 + 6 * mt * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

export function evaluateTrackProperty(keyframes, baseValue, localTime, easingOverride = null) {
  if (!keyframes || keyframes.length === 0) return baseValue;
  const sorted = keyframes; // kept sorted on insert
  if (localTime <= sorted[0].time) return sorted[0].value;
  const last = sorted[sorted.length - 1];
  if (localTime >= last.time) return last.value;

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = Math.max(1e-5, b.time - a.time);
      const u = (localTime - a.time) / span;
      let eased = u;
      const mode = a.easing || 'easeInOut';
      if (mode === 'bounce') {
        eased = bounceOut(u);
      } else if (mode === 'elastic') {
        eased = elasticOut(u);
      } else {
        const bez = easingOverride || a.bezier || EASING_PRESETS[mode] || EASING_PRESETS.easeInOut;
        eased = sampleCubicBezier(u, bez[0], bez[1], bez[2], bez[3]);
      }
      return a.value + (b.value - a.value) * eased;
    }
  }
  return baseValue;
}

function bounceOut(x) {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) return n1 * (x -= 1.5 / d1) * x + 0.75;
  if (x < 2.5 / d1) return n1 * (x -= 2.25 / d1) * x + 0.9375;
  return n1 * (x -= 2.625 / d1) * x + 0.984375;
}

function elasticOut(x) {
  if (x === 0 || x === 1) return x;
  return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
}

export function evaluateClipTransform(clip, globalTime) {
  const localTime = Math.max(0, globalTime - clip.startTime);
  const t = clip.transform;
  const k = clip.keyframes || {};

  const x = evaluateTrackProperty(k.x, t.x, localTime);
  const y = evaluateTrackProperty(k.y, t.y, localTime);
  const scale = evaluateTrackProperty(k.scale, t.scale, localTime);
  const rotation = evaluateTrackProperty(k.rotation, t.rotation, localTime);
  const opacity = Math.max(0, Math.min(1, evaluateTrackProperty(k.opacity, t.opacity, localTime)));

  // Estimate instantaneous motion velocity for motion blur
  const dt = 0.016;
  const prevX = evaluateTrackProperty(k.x, t.x, Math.max(0, localTime - dt));
  const prevY = evaluateTrackProperty(k.y, t.y, Math.max(0, localTime - dt));
  const prevS = evaluateTrackProperty(k.scale, t.scale, Math.max(0, localTime - dt));
  const vx = (x - prevX) / dt;
  const vy = (y - prevY) / dt;
  const vs = (scale - prevS) / dt;

  return {
    x,
    y,
    scale,
    rotation,
    opacity,
    anchorX: t.anchorX ?? 0.5,
    anchorY: t.anchorY ?? 0.5,
    velocityX: vx,
    velocityY: vy,
    velocityScale: vs,
  };
}

export function upsertKeyframe(clip, prop, localTime, value, easing = 'easeInOut', bezier = null) {
  if (!clip.keyframes[prop]) clip.keyframes[prop] = [];
  const list = clip.keyframes[prop];
  const roundedTime = Number(localTime.toFixed(3));
  const existingIdx = list.findIndex(kf => Math.abs(kf.time - roundedTime) < 0.04);
  const bez = bezier || EASING_PRESETS[easing] || EASING_PRESETS.easeInOut;
  if (existingIdx >= 0) {
    list[existingIdx].value = value;
    list[existingIdx].easing = easing;
    list[existingIdx].bezier = [...bez];
  } else {
    list.push({
      id: uid('kf'),
      time: roundedTime,
      value,
      easing,
      bezier: [...bez],
    });
    list.sort((a, b) => a.time - b.time);
  }
}

export const ANIMATION_PRESETS = [
  {
    id: 'pop_in',
    name: 'Pop In',
    apply(clip) {
      const dur = Math.min(0.65, clip.duration * 0.4);
      clip.keyframes.scale = [
        { id: uid('kf'), time: 0, value: 0.15, easing: 'overshoot', bezier: EASING_PRESETS.overshoot },
        { id: uid('kf'), time: dur, value: 1.0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
      ];
      clip.keyframes.opacity = [
        { id: uid('kf'), time: 0, value: 0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
        { id: uid('kf'), time: dur * 0.5, value: 1, easing: 'linear', bezier: EASING_PRESETS.linear },
      ];
    },
  },
  {
    id: 'slide_up',
    name: 'Slide Up Reveal',
    apply(clip) {
      const dur = Math.min(0.75, clip.duration * 0.45);
      clip.keyframes.y = [
        { id: uid('kf'), time: 0, value: 0.45, easing: 'snap', bezier: EASING_PRESETS.snap },
        { id: uid('kf'), time: dur, value: 0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
      ];
      clip.keyframes.opacity = [
        { id: uid('kf'), time: 0, value: 0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
        { id: uid('kf'), time: dur * 0.65, value: 1, easing: 'linear', bezier: EASING_PRESETS.linear },
      ];
    },
  },
  {
    id: 'slide_left',
    name: 'Whip Slide Left',
    apply(clip) {
      const dur = Math.min(0.6, clip.duration * 0.4);
      clip.keyframes.x = [
        { id: uid('kf'), time: 0, value: 0.85, easing: 'dramatic', bezier: EASING_PRESETS.dramatic },
        { id: uid('kf'), time: dur, value: 0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
      ];
      clip.motionBlur = 0.55;
    },
  },
  {
    id: 'zoom_burst',
    name: 'Velocity Zoom In',
    apply(clip) {
      const dur = Math.min(0.8, clip.duration * 0.5);
      clip.keyframes.scale = [
        { id: uid('kf'), time: 0, value: 2.35, easing: 'snap', bezier: EASING_PRESETS.snap },
        { id: uid('kf'), time: dur, value: 1.0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
      ];
      clip.motionBlur = 0.45;
    },
  },
  {
    id: 'ken_burns',
    name: 'Ken Burns Slow Push',
    apply(clip) {
      clip.keyframes.scale = [
        { id: uid('kf'), time: 0, value: 1.0, easing: 'linear', bezier: EASING_PRESETS.linear },
        { id: uid('kf'), time: clip.duration, value: 1.18, easing: 'linear', bezier: EASING_PRESETS.linear },
      ];
    },
  },
  {
    id: 'spin_reveal',
    name: 'Spin Twist In',
    apply(clip) {
      const dur = Math.min(0.7, clip.duration * 0.45);
      clip.keyframes.rotation = [
        { id: uid('kf'), time: 0, value: -35, easing: 'snap', bezier: EASING_PRESETS.snap },
        { id: uid('kf'), time: dur, value: 0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
      ];
      clip.keyframes.scale = [
        { id: uid('kf'), time: 0, value: 0.4, easing: 'snap', bezier: EASING_PRESETS.snap },
        { id: uid('kf'), time: dur, value: 1.0, easing: 'easeOut', bezier: EASING_PRESETS.easeOut },
      ];
    },
  },
  {
    id: 'fade_io',
    name: 'Smooth Fade In/Out',
    apply(clip) {
      const fade = Math.min(0.6, clip.duration * 0.25);
      clip.keyframes.opacity = [
        { id: uid('kf'), time: 0, value: 0, easing: 'easeInOut', bezier: EASING_PRESETS.easeInOut },
        { id: uid('kf'), time: fade, value: 1, easing: 'linear', bezier: EASING_PRESETS.linear },
        { id: uid('kf'), time: Math.max(fade, clip.duration - fade), value: 1, easing: 'easeInOut', bezier: EASING_PRESETS.easeInOut },
        { id: uid('kf'), time: clip.duration, value: 0, easing: 'easeInOut', bezier: EASING_PRESETS.easeInOut },
      ];
    },
  },
  {
    id: 'float_drift',
    name: 'Cinematic Float',
    apply(clip) {
      const mid = clip.duration * 0.5;
      clip.keyframes.y = [
        { id: uid('kf'), time: 0, value: -0.04, easing: 'easeInOut', bezier: EASING_PRESETS.easeInOut },
        { id: uid('kf'), time: mid, value: 0.04, easing: 'easeInOut', bezier: EASING_PRESETS.easeInOut },
        { id: uid('kf'), time: clip.duration, value: -0.04, easing: 'easeInOut', bezier: EASING_PRESETS.easeInOut },
      ];
    },
  },
];
