// Main entry point for SILENT MOTION STUDIO

import { ASPECT_RATIOS, createNewProject, store } from './core/state.js';
import { storage } from './core/storage.js';
import { hydrateProjectMedia, importMediaFiles, parseCubeLUT, seekVideo } from './core/media.js';
import { WebGLCompositor, getTargetDimensions } from './engine/webglRenderer.js';
import { audioEngine } from './engine/audioEngine.js';
import { probeSupportedVideoCodec, saveBlobToDevice } from './engine/exporter.js';
import { TimelineController, triggerHaptic } from './ui/timeline.js';
import { InspectorController } from './ui/panels.js';
import { ModalController } from './ui/modals.js';

let compositor = null;
let timeline = null;
let inspector = null;
let modals = null;
let currentScreen = 'home';
let pendingLutClip = null;
let autosaveTimer = null;
let rafId = 0;
let lastFrameTime = 0;
let lastVideoSyncTime = -1;

// ---------- Toast Helper ----------
export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

// ---------- Screen Navigation ----------
function navigateTo(screenName) {
  currentScreen = screenName;
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(`screen-${screenName}`)?.classList.add('active');

  if (screenName !== 'editor') {
    stopPlayback();
    inspector?.close();
  } else {
    resizeCanvasFrame();
    renderPreviewFrame();
  }
  if (screenName === 'home') refreshHomeProjects();
  if (screenName === 'projects') refreshAllProjects();
  if (screenName === 'settings') renderDiagnostics();
}

// Android Hardware Back Button Handler
window.__smsHandleBack = () => {
  if (modals?.isOpen()) {
    modals.close();
    return true;
  }
  if (inspector?.isOpen()) {
    inspector.close();
    return true;
  }
  if (currentScreen === 'editor' || currentScreen === 'projects' || currentScreen === 'settings') {
    navigateTo('home');
    return true;
  }
  return false;
};

// ---------- Formatting ----------
function formatTimecode(sec) {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const cs = Math.floor((s % 1) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

// ---------- Preview & Playback ----------
function resizeCanvasFrame() {
  const stage = document.getElementById('preview-stage');
  const frame = document.getElementById('canvas-frame');
  if (!stage || !frame || !store.project) return;

  const spec = ASPECT_RATIOS[store.project.aspectRatio] || ASPECT_RATIOS['9:16'];
  const ratio = spec.width / spec.height;
  const maxW = Math.max(120, stage.clientWidth - 20);
  const maxH = Math.max(120, stage.clientHeight - 20);

  let w = maxW;
  let h = w / ratio;
  if (h > maxH) {
    h = maxH;
    w = h * ratio;
  }
  frame.style.width = `${Math.floor(w)}px`;
  frame.style.height = `${Math.floor(h)}px`;
}

function renderPreviewFrame() {
  if (!compositor || !store.project || currentScreen !== 'editor') return;
  const scale = Number(store.settings.previewQuality || 0.75);
  const dims = getTargetDimensions(store.project.aspectRatio, scale);
  compositor.renderFrame(store.project, store.playhead, dims.width, dims.height);

  document.getElementById('empty-stage-cta')?.classList.toggle('hidden', store.project.clips.length > 0);
  document.getElementById('timecode-current').textContent = formatTimecode(store.playhead);
  document.getElementById('timecode-total').textContent = formatTimecode(store.getTimelineDuration());
  timeline?.updatePlayheadPosition();
}

async function syncVideosToPlayhead(timeSec, forceSeek = false) {
  if (!store.project) return;
  for (const clip of store.project.clips) {
    if (clip.type !== 'video') continue;
    const asset = store.mediaAssets.get(clip.mediaId);
    const v = asset?.element;
    if (!v) continue;

    const active = timeSec >= clip.startTime && timeSec <= clip.startTime + clip.duration;
    if (!active) {
      if (!v.paused) v.pause();
      continue;
    }

    const mediaTime = Math.max(0, (timeSec - clip.startTime) * (clip.speed || 1) + (clip.trimIn || 0));
    if (store.isPlaying) {
      v.playbackRate = Math.max(0.25, Math.min(4, clip.speed || 1));
      if (v.paused) {
        try {
          v.currentTime = mediaTime;
          await v.play();
        } catch {
          // fallback seek
        }
      } else if (Math.abs(v.currentTime - mediaTime) > 0.25) {
        v.currentTime = mediaTime;
      }
    } else {
      if (!v.paused) v.pause();
      if (forceSeek || Math.abs(timeSec - lastVideoSyncTime) > 0.02) {
        await seekVideo(v, mediaTime);
      }
    }
  }
  lastVideoSyncTime = timeSec;
}

function startPlayback() {
  if (!store.project || store.isPlaying) return;
  const total = store.getTimelineDuration();
  if (store.playhead >= total - 0.02) {
    store.playhead = 0;
  }
  store.isPlaying = true;
  updatePlayButtonUI();
  audioEngine.schedulePlayback(store.project, store.playhead);
  syncVideosToPlayhead(store.playhead, true);
  lastFrameTime = performance.now();

  const tick = (now) => {
    if (!store.isPlaying) return;
    const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    store.playhead += dt;
    const maxDur = store.getTimelineDuration();
    if (store.playhead >= maxDur) {
      if (store.loopPlayback) {
        store.playhead = 0;
        audioEngine.schedulePlayback(store.project, 0);
        syncVideosToPlayhead(0, true);
      } else {
        store.playhead = maxDur;
        stopPlayback();
        renderPreviewFrame();
        return;
      }
    } else {
      syncVideosToPlayhead(store.playhead, false);
    }
    renderPreviewFrame();
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function stopPlayback() {
  if (!store.isPlaying) return;
  store.isPlaying = false;
  cancelAnimationFrame(rafId);
  audioEngine.stopAll();
  if (store.project) {
    for (const clip of store.project.clips) {
      if (clip.type === 'video') {
        const v = store.mediaAssets.get(clip.mediaId)?.element;
        if (v && !v.paused) v.pause();
      }
    }
  }
  updatePlayButtonUI();
}

function updatePlayButtonUI() {
  document.getElementById('icon-play')?.classList.toggle('hidden', store.isPlaying);
  document.getElementById('icon-pause')?.classList.toggle('hidden', !store.isPlaying);
}

async function seekTo(timeSec) {
  stopPlayback();
  store.playhead = Math.max(0, timeSec);
  await syncVideosToPlayhead(store.playhead, true);
  renderPreviewFrame();
}

// ---------- Project Management & Autosave ----------
async function openProjectInEditor(project, initialTool = null) {
  await hydrateProjectMedia(project);
  store.setProject(project, true);
  updateEditorHeader();
  navigateTo('editor');
  timeline.render();
  await seekTo(0);
  if (initialTool) inspector.open(initialTool);
}

function updateEditorHeader() {
  if (!store.project) return;
  document.getElementById('editor-project-name').textContent = store.project.name;
  document.getElementById('editor-project-badge').textContent = store.project.aspectRatio;
  document.getElementById('btn-undo').disabled = !store.canUndo();
  document.getElementById('btn-redo').disabled = !store.canRedo();
}

async function saveCurrentProject(silent = false) {
  if (!store.project) return;
  try {
    // Capture miniature thumbnail from WebGL canvas if available
    const canvas = document.getElementById('preview-canvas');
    if (canvas && canvas.width > 0 && store.project.clips.length > 0 && currentScreen === 'editor') {
      store.project.thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.55);
    }
    await storage.saveProject(store.project);
    await storage.clearAutosaveDraft();
    if (!silent) showToast('Project saved to IndexedDB', 'success');
  } catch (err) {
    if (!silent) showToast(err.message || 'Save failed', 'error');
  }
}

function restartAutosaveTimer() {
  clearInterval(autosaveTimer);
  const interval = Number(store.settings.autosaveInterval || 15000);
  autosaveTimer = setInterval(() => {
    if (store.project && currentScreen === 'editor') {
      storage.saveAutosaveDraft(store.project).catch(() => {});
    }
  }, interval);
}

async function refreshHomeProjects() {
  const listEl = document.getElementById('home-recent-projects');
  const projects = await storage.listProjects();
  renderProjectCards(listEl, projects.slice(0, 5));
}

async function refreshAllProjects(filter = '') {
  const listEl = document.getElementById('all-projects-list');
  const q = filter.trim().toLowerCase();
  const projects = (await storage.listProjects()).filter(p => !q || p.name.toLowerCase().includes(q));
  renderProjectCards(listEl, projects);
}

function renderProjectCards(container, projects) {
  container.innerHTML = '';
  if (!projects.length) {
    container.innerHTML = '<div class="empty-state-card">No saved projects yet. Tap "New Project" above to start editing.</div>';
    return;
  }
  for (const p of projects) {
    const card = document.createElement('div');
    card.className = 'project-card';
    const dt = new Date(p.updatedAt || p.createdAt).toLocaleDateString();
    card.innerHTML = `
      <div class="project-thumb">
        ${p.thumbnailDataUrl ? `<img src="${p.thumbnailDataUrl}" alt="${p.name}" />` : p.aspectRatio}
      </div>
      <div class="project-meta">
        <h4>${p.name}</h4>
        <p>${p.aspectRatio} • ${p.fps || 30}fps • ${p.clips?.length || 0} clips • ${dt}</p>
      </div>
      <div class="project-card-actions">
        <button class="btn-neon btn-sm open-btn">Open</button>
        <button class="btn-ghost btn-sm del-btn" style="color:var(--rose)">✕</button>
      </div>
    `;
    card.querySelector('.open-btn').addEventListener('click', () => openProjectInEditor(p));
    card.querySelector('.del-btn').addEventListener('click', async () => {
      await storage.deleteProject(p.id);
      refreshHomeProjects();
      refreshAllProjects(document.getElementById('projects-search-input').value);
      showToast('Project deleted');
    });
    container.appendChild(card);
  }
}

function renderDiagnostics() {
  const el = document.getElementById('engine-diagnostics');
  const glOk = !!document.createElement('canvas').getContext('webgl2');
  const mp4 = probeSupportedVideoCodec(true);
  const webAudioOk = !!(window.AudioContext || window.webkitAudioContext);
  const idbOk = !!window.indexedDB;
  const androidCaps = window.AndroidBridge?.getCapabilities ? JSON.parse(window.AndroidBridge.getCapabilities()) : null;

  el.innerHTML = `
    <div class="diag-item"><span>WebGL2 GPU</span><strong>${glOk ? 'Active' : 'Unavailable'}</strong></div>
    <div class="diag-item"><span>Video Encoder</span><strong>${mp4 ? (mp4.isMp4 ? 'MP4 Native' : 'WebM Fallback') : 'Unavailable'}</strong></div>
    <div class="diag-item"><span>Web Audio API</span><strong>${webAudioOk ? 'Ready' : 'Unavailable'}</strong></div>
    <div class="diag-item"><span>Storage Engine</span><strong>${idbOk ? 'IndexedDB' : 'Memory'}</strong></div>
    <div class="diag-item"><span>Runtime Host</span><strong>${androidCaps ? `Android SDK ${androidCaps.sdkInt}` : 'Web Browser'}</strong></div>
    <div class="diag-item"><span>FX Catalog</span><strong>320+ Real Shaders</strong></div>
  `;
}

// ---------- Direct Preview Touch Gestures & Compare Wipe ----------
function setupPreviewInteractions() {
  const frame = document.getElementById('canvas-frame');
  const wipeBar = document.getElementById('compare-wipe-bar');

  // Compare wipe bar drag
  let draggingWipe = false;
  wipeBar.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    draggingWipe = true;
    wipeBar.setPointerCapture(e.pointerId);
  });
  wipeBar.addEventListener('pointermove', (e) => {
    if (!draggingWipe) return;
    const rect = frame.getBoundingClientRect();
    const pos = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
    store.compareWipe.position = pos;
    wipeBar.style.left = `${pos * 100}%`;
    renderPreviewFrame();
  });
  wipeBar.addEventListener('pointerup', () => { draggingWipe = false; });

  // Drag selected visual clip directly on preview canvas
  let dragClip = null;
  let startX = 0, startY = 0, origX = 0, origY = 0, moved = false;

  frame.addEventListener('pointerdown', (e) => {
    const clip = store.getSelectedClip();
    if (!clip || clip.type === 'audio' || store.compareWipe.active) return;
    dragClip = clip;
    startX = e.clientX;
    startY = e.clientY;
    origX = clip.transform.x || 0;
    origY = clip.transform.y || 0;
    moved = false;
    frame.setPointerCapture(e.pointerId);
  });
  frame.addEventListener('pointermove', (e) => {
    if (!dragClip) return;
    const rect = frame.getBoundingClientRect();
    const dx = (e.clientX - startX) / Math.max(1, rect.width);
    const dy = (e.clientY - startY) / Math.max(1, rect.height);
    if (Math.abs(e.clientX - startX) > 3 || Math.abs(e.clientY - startY) > 3) moved = true;
    dragClip.transform.x = Number((origX + dx).toFixed(3));
    dragClip.transform.y = Number((origY - dy).toFixed(3));
    renderPreviewFrame();
  });
  frame.addEventListener('pointerup', () => {
    if (dragClip && moved) {
      store.commitSnapshot('canvas-drag');
    }
    dragClip = null;
  });
}

// ---------- Bootstrap ----------
async function init() {
  const savedSettings = await storage.getSettings();
  if (savedSettings) Object.assign(store.settings, savedSettings);
  store.snapEnabled = store.settings.snapEnabled;
  store.customPresets = await storage.listPresets();

  const savedLuts = await storage.listLuts();
  savedLuts.forEach(l => store.luts.set(l.id, l));

  // Initialize WebGL2 Compositor
  const previewCanvas = document.getElementById('preview-canvas');
  try {
    compositor = new WebGLCompositor(previewCanvas);
  } catch (err) {
    showToast(err.message, 'error');
  }

  modals = new ModalController({
    onOpenProject: (proj) => openProjectInEditor(proj),
    onToast: showToast,
  });

  timeline = new TimelineController({
    onSeek: (t) => seekTo(t),
    onToast: showToast,
    onOpenTool: (tool) => inspector.open(tool),
  });

  const mediaInput = document.getElementById('file-input-media');
  const lutInput = document.getElementById('file-input-lut');
  const projInput = document.getElementById('file-input-project');

  const handleMediaImport = async (files) => {
    if (!files?.length) return;
    showToast(`Importing ${files.length} file(s)...`);
    const imported = await importMediaFiles(files);
    if (!imported.length) {
      showToast('Unsupported media format selected.', 'error');
      return;
    }
    store.commitSnapshot('import-media');
    if (inspector.activeTool === 'media') inspector.render();
    showToast(`Imported ${imported.length} asset(s)`, 'success');
  };

  inspector = new InspectorController({
    onRenderPreview: () => renderPreviewFrame(),
    onRenderTimeline: () => timeline.render(),
    onTriggerMediaImport: (droppedFiles) => {
      if (droppedFiles) handleMediaImport(droppedFiles);
      else mediaInput.click();
    },
    onTriggerLutImport: (clip) => {
      pendingLutClip = clip;
      lutInput.click();
    },
    onToast: showToast,
  });

  mediaInput.addEventListener('change', async (e) => {
    await handleMediaImport(e.target.files);
    e.target.value = '';
  });

  lutInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !pendingLutClip) return;
    try {
      const txt = await file.text();
      const lut = parseCubeLUT(txt, file.name);
      store.luts.set(lut.id, lut);
      await storage.saveLut(lut);
      pendingLutClip.color.lutId = lut.id;
      pendingLutClip.color.lutName = lut.name;
      store.commitSnapshot('load-lut');
      inspector.render();
      renderPreviewFrame();
      showToast(`Loaded LUT "${lut.name}"`, 'success');
    } catch (err) {
      showToast(err.message || 'Invalid .cube LUT', 'error');
    }
  });

  projInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed.tracks || !parsed.clips) throw new Error('Invalid .smsproj file');
      await openProjectInEditor(parsed);
      showToast(`Opened "${parsed.name}"`, 'success');
    } catch (err) {
      showToast(err.message || 'Failed to open project file', 'error');
    }
  });

  // Subscribe to Store changes
  store.subscribe((ev) => {
    updateEditorHeader();
    if (ev !== 'preview-frame') {
      timeline.render();
    }
    renderPreviewFrame();
  });

  // Wire Home & Navigation Buttons
  document.getElementById('btn-home-projects').addEventListener('click', () => navigateTo('projects'));
  document.getElementById('btn-view-all-projects').addEventListener('click', () => navigateTo('projects'));
  document.getElementById('btn-home-settings').addEventListener('click', () => navigateTo('settings'));
  document.getElementById('btn-projects-back').addEventListener('click', () => navigateTo('home'));
  document.getElementById('btn-settings-back').addEventListener('click', () => navigateTo('home'));
  document.getElementById('btn-new-project-hero').addEventListener('click', () => modals.openNewProjectModal('9:16'));
  document.getElementById('btn-projects-new').addEventListener('click', () => modals.openNewProjectModal('9:16'));
  document.getElementById('btn-import-project-file').addEventListener('click', () => projInput.click());
  document.getElementById('projects-search-input').addEventListener('input', (e) => refreshAllProjects(e.target.value));

  document.querySelectorAll('[data-quick-ratio]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ratio = btn.dataset.quickRatio;
      const proj = createNewProject({ name: `Motion ${ratio}`, aspectRatio: ratio, fps: 30 });
      openProjectInEditor(proj, 'media');
    });
  });

  document.querySelectorAll('[data-open-module]').forEach(btn => {
    btn.addEventListener('click', () => {
      const mod = btn.dataset.openModule;
      const proj = createNewProject({ name: `Studio ${mod.toUpperCase()}`, aspectRatio: '9:16', fps: 30 });
      openProjectInEditor(proj, mod);
    });
  });

  // Wire Editor Controls
  document.getElementById('btn-editor-home').addEventListener('click', async () => {
    await saveCurrentProject(true);
    navigateTo('home');
  });
  document.getElementById('btn-project-meta').addEventListener('click', () => modals.openProjectSettingsModal());
  document.getElementById('btn-undo').addEventListener('click', () => {
    if (store.undo()) {
      triggerHaptic('tick');
      inspector.render();
    }
  });
  document.getElementById('btn-redo').addEventListener('click', () => {
    if (store.redo()) {
      triggerHaptic('tick');
      inspector.render();
    }
  });
  document.getElementById('btn-save-project').addEventListener('click', () => saveCurrentProject(false));
  document.getElementById('btn-open-export').addEventListener('click', () => modals.openExportModal());
  document.getElementById('btn-stage-add-media').addEventListener('click', () => inspector.open('media'));

  // Transport Bar
  document.getElementById('btn-play-pause').addEventListener('click', () => {
    if (store.isPlaying) stopPlayback();
    else startPlayback();
  });
  document.getElementById('btn-jump-start').addEventListener('click', () => seekTo(0));
  document.getElementById('btn-loop-toggle').addEventListener('click', (e) => {
    store.loopPlayback = !store.loopPlayback;
    e.currentTarget.classList.toggle('active', store.loopPlayback);
  });
  document.getElementById('btn-loop-toggle').classList.toggle('active', store.loopPlayback);

  document.getElementById('btn-snap-toggle').addEventListener('click', (e) => {
    store.snapEnabled = !store.snapEnabled;
    e.currentTarget.classList.toggle('active', store.snapEnabled);
  });
  document.getElementById('btn-zoom-in').addEventListener('click', () => {
    store.pixelsPerSecond = Math.min(220, store.pixelsPerSecond * 1.25);
    timeline.render();
  });
  document.getElementById('btn-zoom-out').addEventListener('click', () => {
    store.pixelsPerSecond = Math.max(20, store.pixelsPerSecond * 0.8);
    timeline.render();
  });

  // Bottom Dock
  document.querySelectorAll('.dock-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tool = btn.dataset.tool;
      if (inspector.activeTool === tool) inspector.close();
      else inspector.open(tool);
    });
  });

  // Settings Screen Controls
  const bindSetting = (id, key, isBool = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (isBool) el.checked = !!store.settings[key];
    else el.value = String(store.settings[key]);
    el.addEventListener('change', async () => {
      store.settings[key] = isBool ? el.checked : (isNaN(Number(el.value)) ? el.value : Number(el.value));
      if (key === 'snapEnabled') {
        store.snapEnabled = store.settings.snapEnabled;
        document.getElementById('btn-snap-toggle')?.classList.toggle('active', store.snapEnabled);
      }
      if (key === 'safeGuides') {
        document.getElementById('safe-guides-overlay')?.classList.toggle('hidden', !store.settings.safeGuides);
      }
      if (key === 'autosaveInterval') restartAutosaveTimer();
      await storage.saveSettings(store.settings);
      renderPreviewFrame();
    });
  };
  bindSetting('setting-preview-quality', 'previewQuality');
  bindSetting('setting-autosave-interval', 'autosaveInterval');
  bindSetting('setting-snap-enabled', 'snapEnabled', true);
  bindSetting('setting-haptics-enabled', 'hapticsEnabled', true);
  bindSetting('setting-safe-guides', 'safeGuides', true);
  document.getElementById('safe-guides-overlay')?.classList.toggle('hidden', !store.settings.safeGuides);

  document.getElementById('btn-clear-cache').addEventListener('click', () => {
    compositor?.textCanvasCache.clear();
    showToast('Render frame cache cleared', 'success');
  });
  document.getElementById('btn-export-all-presets').addEventListener('click', async () => {
    const blob = new Blob([JSON.stringify(store.customPresets, null, 2)], { type: 'application/json' });
    await saveBlobToDevice(blob, 'silent_motion_presets.json', 'application/json', false);
    showToast('Presets JSON saved', 'success');
  });

  // Crash Recovery Banner Check
  const draft = await storage.getAutosaveDraft();
  if (draft?.project) {
    const banner = document.getElementById('recovery-banner');
    document.getElementById('recovery-meta').textContent = `${draft.project.name} • ${new Date(draft.savedAt).toLocaleTimeString()}`;
    banner.classList.remove('hidden');
    document.getElementById('btn-recover-restore').addEventListener('click', async () => {
      banner.classList.add('hidden');
      await openProjectInEditor(draft.project);
      showToast('Unsaved project restored', 'success');
    });
    document.getElementById('btn-recover-dismiss').addEventListener('click', async () => {
      banner.classList.add('hidden');
      await storage.clearAutosaveDraft();
    });
  }

  setupPreviewInteractions();
  window.addEventListener('resize', () => {
    resizeCanvasFrame();
    renderPreviewFrame();
    timeline?.drawRuler();
  });

  restartAutosaveTimer();
  await refreshHomeProjects();
}

init().catch(err => {
  console.error('Initialization failed:', err);
  showToast('Studio initialization error: ' + err.message, 'error');
});
