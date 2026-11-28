// Inspector Sheets: Media Library, Text/Blend/Mask, 320+ Effects Library, Color Grading, S-Sharpen, Glass FX, Motion/Bezier, Audio, Speed

import {
  createClip,
  defaultColorGrading,
  defaultGlass,
  defaultSharpen,
  deepClone,
  store,
  uid,
} from '../core/state.js';
import { releaseUnusedMediaAsset } from '../core/media.js';
import { storage } from '../core/storage.js';
import { EFFECTS_CATALOG, EFFECT_CATEGORIES } from '../engine/effectsCatalog.js';
import { ANIMATION_PRESETS, EASING_PRESETS, upsertKeyframe } from '../engine/animation.js';
import {
  createSliderRow,
  mountBezierGraphEditor,
  mountColorWheel,
  mountRGBCurveEditor,
} from './widgets.js';

export class InspectorController {
  constructor({ onRenderPreview, onRenderTimeline, onTriggerMediaImport, onTriggerLutImport, onToast }) {
    this.onRenderPreview = onRenderPreview;
    this.onRenderTimeline = onRenderTimeline;
    this.onTriggerMediaImport = onTriggerMediaImport;
    this.onTriggerLutImport = onTriggerLutImport;
    this.onToast = onToast;

    this.sheet = document.getElementById('inspector-sheet');
    this.titleEl = document.getElementById('sheet-title');
    this.bodyEl = document.getElementById('sheet-body');
    this.resetBtn = document.getElementById('btn-sheet-reset');
    this.closeBtn = document.getElementById('btn-sheet-close');

    this.activeTool = null;
    this.fxCategory = 'All';
    this.fxSearch = '';
    this.fxTab = 'browse';
    this.colorTab = 'tone';
    this.curveChannel = 'master';
    this.motionProp = 'scale';

    this.closeBtn.addEventListener('click', () => this.close());
  }

  isOpen() {
    return !this.sheet.classList.contains('hidden');
  }

  close() {
    this.activeTool = null;
    store.activeTool = null;
    store.compareWipe.active = false;
    document.getElementById('compare-wipe-bar')?.classList.add('hidden');
    document.querySelectorAll('.dock-btn').forEach(b => b.classList.remove('active'));
    this.sheet.classList.add('hidden');
    this.bodyEl.innerHTML = '';
    this.onRenderPreview();
  }

  open(tool) {
    this.activeTool = tool;
    store.activeTool = tool;
    document.querySelectorAll('.dock-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
    this.sheet.classList.remove('hidden');
    this.resetBtn.classList.add('hidden');
    this.resetBtn.onclick = null;
    if (tool !== 'sharpen') {
      store.compareWipe.active = false;
      document.getElementById('compare-wipe-bar')?.classList.add('hidden');
    }
    this.render();
  }

  render() {
    if (!this.activeTool) return;
    this.bodyEl.innerHTML = '';

    const needsClip = ['effects', 'color', 'sharpen', 'glass', 'motion', 'speed'].includes(this.activeTool);
    const clip = store.getSelectedClip();
    if (needsClip && !clip) {
      this.titleEl.textContent = 'Select a Clip';
      this.bodyEl.innerHTML = `
        <div class="empty-state-card">
          Import or select a video, photo, or text clip on the timeline to edit this module.
          <div style="margin-top:12px">
            <button id="ins-open-media" class="btn-neon btn-sm">Open Media Library</button>
          </div>
        </div>`;
      this.bodyEl.querySelector('#ins-open-media')?.addEventListener('click', () => this.open('media'));
      return;
    }

    switch (this.activeTool) {
      case 'media': this._renderMedia(); break;
      case 'text': this._renderText(clip); break;
      case 'effects': this._renderEffects(clip); break;
      case 'color': this._renderColor(clip); break;
      case 'sharpen': this._renderSharpen(clip); break;
      case 'glass': this._renderGlass(clip); break;
      case 'motion': this._renderMotion(clip); break;
      case 'audio': this._renderAudio(clip); break;
      case 'speed': this._renderSpeed(clip); break;
    }
  }

  _addClipToTimeline(asset) {
    if (!store.project) return;
    const tracks = store.project.tracks;
    let targetTrack = tracks.find(t => t.type === asset.kind);
    if (!targetTrack) {
      targetTrack = asset.kind === 'audio'
        ? tracks.find(t => t.type === 'audio')
        : tracks.find(t => t.type === 'video' || t.type === 'image');
    }
    const startAt = store.playhead;
    const clip = createClip({
      trackId: targetTrack.id,
      mediaId: asset.id,
      type: asset.kind,
      name: asset.name,
      startTime: startAt,
      duration: Math.min(30, asset.duration || 5),
      mediaDuration: asset.duration || 5,
    });
    store.project.clips.push(clip);
    store.selectedClipId = clip.id;
    store.commitSnapshot('add-clip');
    this.onRenderTimeline();
    this.onRenderPreview();
    this.onToast(`Added "${asset.name}" to ${targetTrack.name}`, 'success');
  }

  _renderMedia() {
    this.titleEl.textContent = 'Media Library & Import';
    const zone = document.createElement('div');
    zone.className = 'drop-zone';
    zone.innerHTML = `
      <strong style="font-size:13px">Import Photos, Videos & Audio</strong>
      <small style="color:var(--text-secondary);font-size:11px">Multi-select supported • Drag & drop or tap below</small>
      <button id="btn-pick-media" class="btn-neon btn-sm">Choose Files from Device</button>
    `;
    zone.querySelector('#btn-pick-media').addEventListener('click', () => this.onTriggerMediaImport());
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', async (e) => {
      e.preventDefault();
      zone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) {
        this.onTriggerMediaImport(e.dataTransfer.files);
      }
    });
    this.bodyEl.appendChild(zone);

    const mediaList = (store.project?.mediaIds || [])
      .map(id => store.mediaAssets.get(id))
      .filter(Boolean);

    if (!mediaList.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state-card';
      empty.textContent = 'No media imported in this project yet. Tap "Choose Files from Device" above.';
      this.bodyEl.appendChild(empty);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'media-grid';
    for (const asset of mediaList) {
      const card = document.createElement('div');
      card.className = 'media-card';
      const durText = asset.kind === 'image' ? 'IMG' : `${(asset.duration || 0).toFixed(1)}s`;
      card.innerHTML = `
        <div class="media-preview-box">
          ${asset.thumbDataUrl ? `<img src="${asset.thumbDataUrl}" alt="${asset.name}" />` : `<span style="font-size:22px">${asset.kind === 'audio' ? '🎵' : '🎬'}</span>`}
          <span class="media-type-badge">${asset.kind.toUpperCase()}</span>
          <span class="media-dur-badge">${durText}</span>
        </div>
        <div class="media-card-foot">
          <span title="${asset.name}">${asset.name}</span>
          <div class="media-card-btns">
            <button class="add-btn">+ Timeline</button>
            <button class="del" title="Remove">✕</button>
          </div>
        </div>
      `;
      card.querySelector('.add-btn').addEventListener('click', () => this._addClipToTimeline(asset));
      card.querySelector('.del').addEventListener('click', async () => {
        store.project.mediaIds = store.project.mediaIds.filter(id => id !== asset.id);
        store.project.clips = store.project.clips.filter(c => c.mediaId !== asset.id);
        await releaseUnusedMediaAsset(asset.id);
        store.commitSnapshot('delete-media');
        this.render();
      });
      grid.appendChild(card);
    }
    this.bodyEl.appendChild(grid);
  }

  _renderText(clip) {
    this.titleEl.textContent = 'Text, Blend & Masking';
    const addBtn = document.createElement('button');
    addBtn.className = 'btn-neon btn-sm';
    addBtn.textContent = '+ Add New Text Layer at Playhead';
    addBtn.addEventListener('click', () => {
      const trk = store.project.tracks.find(t => t.type === 'text') || store.project.tracks[0];
      const newClip = createClip({
        trackId: trk.id,
        type: 'text',
        name: 'Text Title',
        startTime: store.playhead,
        duration: 4,
      });
      store.project.clips.push(newClip);
      store.selectedClipId = newClip.id;
      store.commitSnapshot('add-text');
      this.render();
    });
    this.bodyEl.appendChild(addBtn);

    if (clip?.type === 'text' && clip.textData) {
      const td = clip.textData;
      const box = document.createElement('div');
      box.className = 'settings-card';
      box.innerHTML = `
        <h3>Text Styling</h3>
        <textarea id="txt-content" rows="2" class="studio-input">${td.text}</textarea>
        <div style="display:flex;gap:8px">
          <select id="txt-font" class="studio-select" style="flex:1">
            <option value="sans-serif" ${td.fontFamily === 'sans-serif' ? 'selected' : ''}>Sans Pro</option>
            <option value="serif" ${td.fontFamily === 'serif' ? 'selected' : ''}>Editorial Serif</option>
            <option value="monospace" ${td.fontFamily === 'monospace' ? 'selected' : ''}>Studio Mono</option>
          </select>
          <input id="txt-color" type="color" value="${td.color || '#ffffff'}" title="Fill Color" style="width:44px;height:38px;border:none;background:none" />
          <input id="txt-stroke-color" type="color" value="${td.strokeColor || '#00e5ff'}" title="Stroke Color" style="width:44px;height:38px;border:none;background:none" />
        </div>
      `;
      box.querySelector('#txt-content').addEventListener('input', (e) => {
        td.text = e.target.value;
        clip.name = e.target.value.slice(0, 18) || 'Text';
        this.onRenderPreview();
      });
      box.querySelector('#txt-content').addEventListener('change', () => store.commitSnapshot('text'));
      box.querySelector('#txt-font').addEventListener('change', (e) => {
        td.fontFamily = e.target.value;
        store.commitSnapshot('text');
      });
      box.querySelector('#txt-color').addEventListener('input', (e) => {
        td.color = e.target.value;
        this.onRenderPreview();
      });
      box.querySelector('#txt-stroke-color').addEventListener('input', (e) => {
        td.strokeColor = e.target.value;
        this.onRenderPreview();
      });
      box.appendChild(createSliderRow({
        label: 'Font Size', value: td.fontSize || 64, min: 20, max: 160, step: 2, defaultValue: 64,
        format: v => `${Math.round(v)}px`,
        onInput: v => { td.fontSize = v; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('text'),
      }));
      box.appendChild(createSliderRow({
        label: 'Neon Glow Blur', value: td.shadowBlur ?? 12, min: 0, max: 40, step: 1, defaultValue: 12,
        format: v => `${Math.round(v)}`,
        onInput: v => { td.shadowBlur = v; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('text'),
      }));
      this.bodyEl.appendChild(box);
    }

    if (clip && clip.type !== 'audio') {
      const compCard = document.createElement('div');
      compCard.className = 'settings-card';
      compCard.innerHTML = `
        <h3>Blend Mode & Shape Mask</h3>
        <div style="display:flex;gap:8px">
          <select id="blend-sel" class="studio-select" style="flex:1">
            ${['normal', 'screen', 'multiply', 'overlay', 'add', 'difference'].map(m =>
              `<option value="${m}" ${clip.blendMode === m ? 'selected' : ''}>Blend: ${m.toUpperCase()}</option>`
            ).join('')}
          </select>
          <select id="mask-sel" class="studio-select" style="flex:1">
            ${['none', 'circle', 'rect', 'linear', 'radial', 'diamond', 'star', 'heart'].map(m =>
              `<option value="${m}" ${clip.mask?.type === m ? 'selected' : ''}>Mask: ${m.toUpperCase()}</option>`
            ).join('')}
          </select>
        </div>
        <label class="setting-row">
          <span>Invert Mask</span>
          <input id="mask-inv" type="checkbox" class="studio-switch" ${clip.mask?.invert ? 'checked' : ''} />
        </label>
      `;
      compCard.querySelector('#blend-sel').addEventListener('change', (e) => {
        clip.blendMode = e.target.value;
        store.commitSnapshot('blend');
      });
      compCard.querySelector('#mask-sel').addEventListener('change', (e) => {
        clip.mask.type = e.target.value;
        store.commitSnapshot('mask');
      });
      compCard.querySelector('#mask-inv').addEventListener('change', (e) => {
        clip.mask.invert = e.target.checked;
        store.commitSnapshot('mask');
      });
      compCard.appendChild(createSliderRow({
        label: 'Mask Scale', value: clip.mask?.scale ?? 0.75, min: 0.1, max: 2.0, step: 0.02, defaultValue: 0.75,
        onInput: v => { clip.mask.scale = v; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('mask'),
      }));
      compCard.appendChild(createSliderRow({
        label: 'Mask Feather', value: clip.mask?.feather ?? 0.08, min: 0.0, max: 0.5, step: 0.01, defaultValue: 0.08,
        onInput: v => { clip.mask.feather = v; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('mask'),
      }));
      this.bodyEl.appendChild(compCard);
    }
  }

  _renderEffects(clip) {
    this.titleEl.textContent = `Effects Library (${EFFECTS_CATALOG.length}+ FX)`;
    const tabs = document.createElement('div');
    tabs.className = 'tabs-row';
    tabs.innerHTML = `
      <button class="tab-pill ${this.fxTab === 'browse' ? 'active' : ''}" data-ft="browse">Browse ${EFFECTS_CATALOG.length}+ FX</button>
      <button class="tab-pill ${this.fxTab === 'stack' ? 'active' : ''}" data-ft="stack">Active Stack (${clip.effects.length})</button>
      <button class="tab-pill ${this.fxTab === 'presets' ? 'active' : ''}" data-ft="presets">Saved Presets</button>
    `;
    tabs.querySelectorAll('[data-ft]').forEach(b => b.addEventListener('click', () => {
      this.fxTab = b.dataset.ft;
      this.render();
    }));
    this.bodyEl.appendChild(tabs);

    if (this.fxTab === 'browse') {
      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'studio-input';
      search.placeholder = 'Search 320+ effects (e.g. S-Sharpen, Glass, VHS, Glitch)...';
      search.value = this.fxSearch;
      search.addEventListener('input', (e) => {
        this.fxSearch = e.target.value.toLowerCase();
        renderGrid();
      });
      this.bodyEl.appendChild(search);

      const catRow = document.createElement('div');
      catRow.className = 'tabs-row';
      EFFECT_CATEGORIES.forEach(cat => {
        const pill = document.createElement('button');
        pill.className = `tab-pill ${this.fxCategory === cat ? 'active' : ''}`;
        pill.textContent = cat;
        pill.addEventListener('click', () => {
          this.fxCategory = cat;
          catRow.querySelectorAll('.tab-pill').forEach(p => p.classList.toggle('active', p === pill));
          renderGrid();
        });
        catRow.appendChild(pill);
      });
      this.bodyEl.appendChild(catRow);

      const grid = document.createElement('div');
      grid.className = 'fx-grid';
      this.bodyEl.appendChild(grid);

      const renderGrid = () => {
        const filtered = EFFECTS_CATALOG.filter(fx => {
          if (this.fxCategory !== 'All' && fx.category !== this.fxCategory) return false;
          if (this.fxSearch && !fx.name.toLowerCase().includes(this.fxSearch) && !fx.category.toLowerCase().includes(this.fxSearch)) return false;
          return true;
        });
        grid.innerHTML = '';
        filtered.slice(0, 90).forEach(fx => {
          const card = document.createElement('button');
          card.className = 'fx-card';
          card.innerHTML = `<strong>${fx.name}</strong><small>${fx.category}</small>`;
          card.addEventListener('click', () => {
            clip.effects.push({
              instanceId: uid('fx'),
              effectId: fx.id,
              name: fx.name,
              category: fx.category,
              kernel: fx.kernel,
              p1Label: fx.p1Label,
              p2Label: fx.p2Label,
              p3Label: fx.p3Label,
              enabled: true,
              ...deepClone(fx.defaults),
            });
            store.commitSnapshot('add-fx');
            this.onToast(`Added ${fx.name}`, 'success');
            this.fxTab = 'stack';
            this.render();
          });
          grid.appendChild(card);
        });
      };
      renderGrid();
    } else if (this.fxTab === 'stack') {
      if (!clip.effects.length) {
        this.bodyEl.innerHTML += '<div class="empty-state-card">No effects stacked on this clip yet. Browse 320+ FX to add one.</div>';
        return;
      }
      const saveRow = document.createElement('button');
      saveRow.className = 'btn-neon btn-sm';
      saveRow.textContent = 'Save Effect Stack as Preset';
      saveRow.addEventListener('click', async () => {
        const name = prompt('Preset Name:', `${clip.name} FX Preset`);
        if (!name) return;
        const preset = { id: uid('pre'), kind: 'effects', name, effects: deepClone(clip.effects) };
        await storage.savePreset(preset);
        store.customPresets.push(preset);
        this.onToast(`Saved "${name}"`, 'success');
      });
      this.bodyEl.appendChild(saveRow);

      clip.effects.forEach((fx, idx) => {
        const item = document.createElement('div');
        item.className = 'fx-stack-item';
        item.innerHTML = `
          <div class="fx-stack-head">
            <div><strong style="font-size:13px">${fx.name}</strong> <small style="color:var(--text-muted)">(${fx.category})</small></div>
            <div class="fx-stack-actions">
              <button class="btn-ghost btn-xs" data-act="up">↑</button>
              <button class="btn-ghost btn-xs" data-act="down">↓</button>
              <button class="btn-ghost btn-xs" data-act="toggle">${fx.enabled ? 'ON' : 'OFF'}</button>
              <button class="btn-ghost btn-xs" data-act="reset">↺</button>
              <button class="btn-ghost btn-xs" data-act="del" style="color:var(--rose)">✕</button>
            </div>
          </div>
        `;
        item.querySelector('[data-act="up"]').addEventListener('click', () => {
          if (idx > 0) {
            [clip.effects[idx - 1], clip.effects[idx]] = [clip.effects[idx], clip.effects[idx - 1]];
            store.commitSnapshot('fx-order');
            this.render();
          }
        });
        item.querySelector('[data-act="down"]').addEventListener('click', () => {
          if (idx < clip.effects.length - 1) {
            [clip.effects[idx + 1], clip.effects[idx]] = [clip.effects[idx], clip.effects[idx + 1]];
            store.commitSnapshot('fx-order');
            this.render();
          }
        });
        item.querySelector('[data-act="toggle"]').addEventListener('click', () => {
          fx.enabled = !fx.enabled;
          store.commitSnapshot('fx-toggle');
          this.render();
        });
        item.querySelector('[data-act="reset"]').addEventListener('click', () => {
          const def = EFFECTS_CATALOG.find(e => e.id === fx.effectId)?.defaults;
          if (def) Object.assign(fx, deepClone(def));
          store.commitSnapshot('fx-reset');
          this.render();
        });
        item.querySelector('[data-act="del"]').addEventListener('click', () => {
          clip.effects.splice(idx, 1);
          store.commitSnapshot('fx-del');
          this.render();
        });

        item.appendChild(createSliderRow({
          label: 'Intensity', value: fx.intensity, min: 0, max: 1, step: 0.01, defaultValue: 0.6,
          onInput: v => { fx.intensity = v; this.onRenderPreview(); },
          onChange: () => store.commitSnapshot('fx-param'),
        }));
        [
          ['param1', fx.p1Label || 'Param 1'],
          ['param2', fx.p2Label || 'Param 2'],
          ['param3', fx.p3Label || 'Param 3'],
        ].forEach(([key, lbl]) => {
          item.appendChild(createSliderRow({
            label: lbl, value: fx[key] ?? 0.5, min: 0, max: 1, step: 0.01, defaultValue: 0.5,
            onInput: v => { fx[key] = v; this.onRenderPreview(); },
            onChange: () => store.commitSnapshot('fx-param'),
          }));
        });
        this.bodyEl.appendChild(item);
      });
    } else {
      const fxPresets = store.customPresets.filter(p => p.kind === 'effects');
      if (!fxPresets.length) {
        this.bodyEl.innerHTML += '<div class="empty-state-card">No saved FX presets yet. Build a stack and tap "Save Effect Stack as Preset".</div>';
        return;
      }
      fxPresets.forEach(p => {
        const card = document.createElement('div');
        card.className = 'project-card';
        card.innerHTML = `<div class="project-meta"><h4>${p.name}</h4><p>${p.effects.length} stacked effects</p></div><button class="btn-neon btn-sm">Apply</button>`;
        card.querySelector('button').addEventListener('click', () => {
          clip.effects.push(...deepClone(p.effects).map(e => ({ ...e, instanceId: uid('fx') })));
          store.commitSnapshot('apply-fx-preset');
          this.fxTab = 'stack';
          this.render();
        });
        this.bodyEl.appendChild(card);
      });
    }
  }

  _renderColor(clip) {
    this.titleEl.textContent = 'Color Grading Studio';
    this.resetBtn.classList.remove('hidden');
    this.resetBtn.onclick = () => {
      clip.color = defaultColorGrading();
      store.commitSnapshot('color-reset');
      this.render();
    };

    const cg = clip.color;
    const tabs = document.createElement('div');
    tabs.className = 'tabs-row';
    tabs.innerHTML = `
      <button class="tab-pill ${this.colorTab === 'tone' ? 'active' : ''}" data-ct="tone">Tone & Temp</button>
      <button class="tab-pill ${this.colorTab === 'curves' ? 'active' : ''}" data-ct="curves">RGB Curves</button>
      <button class="tab-pill ${this.colorTab === 'wheels' ? 'active' : ''}" data-ct="wheels">Color Wheels</button>
      <button class="tab-pill ${this.colorTab === 'luts' ? 'active' : ''}" data-ct="luts">LUT & Presets</button>
    `;
    tabs.querySelectorAll('[data-ct]').forEach(b => b.addEventListener('click', () => {
      this.colorTab = b.dataset.ct;
      this.render();
    }));
    this.bodyEl.appendChild(tabs);

    if (this.colorTab === 'tone') {
      const specs = [
        ['exposure', 'Exposure', -2, 2, 0.02, 0],
        ['brightness', 'Brightness', -0.5, 0.5, 0.01, 0],
        ['contrast', 'Contrast', -0.8, 1.2, 0.01, 0],
        ['saturation', 'Saturation', -1, 1.5, 0.01, 0],
        ['vibrance', 'Vibrance', -1, 1.5, 0.01, 0],
        ['temperature', 'Temperature', -1, 1, 0.01, 0],
        ['tint', 'Tint', -1, 1, 0.01, 0],
        ['highlights', 'Highlights', -1, 1, 0.01, 0],
        ['shadows', 'Shadows', -1, 1, 0.01, 0],
        ['whites', 'Whites', -1, 1, 0.01, 0],
        ['blacks', 'Blacks', -1, 1, 0.01, 0],
        ['gamma', 'Gamma', 0.4, 2.4, 0.02, 1.0],
      ];
      specs.forEach(([k, lbl, min, max, step, def]) => {
        this.bodyEl.appendChild(createSliderRow({
          label: lbl, value: cg[k] ?? def, min, max, step, defaultValue: def,
          onInput: v => { cg[k] = v; this.onRenderPreview(); },
          onChange: () => store.commitSnapshot('color'),
        }));
      });
    } else if (this.colorTab === 'curves') {
      const chRow = document.createElement('div');
      chRow.className = 'tabs-row';
      [['master', 'Master', '#ffffff'], ['r', 'Red', '#f43f5e'], ['g', 'Green', '#10b981'], ['b', 'Blue', '#3b82f6']].forEach(([k, lbl, col]) => {
        const b = document.createElement('button');
        b.className = `tab-pill ${this.curveChannel === k ? 'active' : ''}`;
        b.textContent = lbl;
        b.addEventListener('click', () => { this.curveChannel = k; this.render(); });
        chRow.appendChild(b);
      });
      this.bodyEl.appendChild(chRow);

      const wrap = document.createElement('div');
      wrap.className = 'curve-canvas-wrap';
      wrap.innerHTML = `<canvas id="rgb-curve-canvas"></canvas><button id="reset-curve-ch" class="btn-ghost btn-xs">Reset ${this.curveChannel.toUpperCase()} Curve</button>`;
      this.bodyEl.appendChild(wrap);

      const colors = { master: '#ffffff', r: '#f43f5e', g: '#10b981', b: '#3b82f6' };
      mountRGBCurveEditor(
        wrap.querySelector('#rgb-curve-canvas'),
        () => cg.curves[this.curveChannel],
        colors[this.curveChannel],
        () => this.onRenderPreview(),
        () => store.commitSnapshot('curve')
      );
      wrap.querySelector('#reset-curve-ch').addEventListener('click', () => {
        cg.curves[this.curveChannel] = [[0, 0], [0.5, 0.5], [1, 1]];
        store.commitSnapshot('curve-reset');
        this.render();
      });
    } else if (this.colorTab === 'wheels') {
      const grid = document.createElement('div');
      grid.className = 'wheels-grid';
      ['shadows', 'midtones', 'highlights'].forEach(wKey => {
        const box = document.createElement('div');
        box.className = 'wheel-box';
        box.innerHTML = `<span>${wKey.toUpperCase()}</span><canvas class="wheel-canvas"></canvas><button class="mini-reset">Reset</button>`;
        const canvas = box.querySelector('canvas');
        const handle = mountColorWheel(
          canvas,
          cg.wheels[wKey],
          pos => { cg.wheels[wKey] = pos; this.onRenderPreview(); },
          () => store.commitSnapshot('wheel')
        );
        box.querySelector('.mini-reset').addEventListener('click', () => {
          cg.wheels[wKey] = { x: 0, y: 0 };
          handle.reset();
          store.commitSnapshot('wheel-reset');
        });
        grid.appendChild(box);
      });
      this.bodyEl.appendChild(grid);
    } else {
      const lutCard = document.createElement('div');
      lutCard.className = 'settings-card';
      lutCard.innerHTML = `
        <h3>3D LUT (.cube)</h3>
        <div class="diag-item"><span>Active LUT</span><strong>${cg.lutName || 'None'}</strong></div>
        <div class="hero-cta-row">
          <button id="btn-load-cube" class="btn-neon btn-sm">Import .cube LUT</button>
          <button id="btn-clear-lut" class="btn-ghost btn-sm">Clear LUT</button>
        </div>
      `;
      lutCard.querySelector('#btn-load-cube').addEventListener('click', () => this.onTriggerLutImport(clip));
      lutCard.querySelector('#btn-clear-lut').addEventListener('click', () => {
        cg.lutId = null; cg.lutName = 'None';
        store.commitSnapshot('lut-clear');
        this.render();
      });
      lutCard.appendChild(createSliderRow({
        label: 'LUT Strength', value: cg.lutStrength ?? 1.0, min: 0, max: 1, step: 0.01, defaultValue: 1,
        onInput: v => { cg.lutStrength = v; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('lut-strength'),
      }));
      this.bodyEl.appendChild(lutCard);

      const savePresetBtn = document.createElement('button');
      savePresetBtn.className = 'btn-secondary-lg';
      savePresetBtn.textContent = 'Save Current Color Grade as Preset';
      savePresetBtn.addEventListener('click', async () => {
        const name = prompt('Color Preset Name:', 'Cinema Look');
        if (!name) return;
        const preset = { id: uid('col'), kind: 'color', name, color: deepClone(cg) };
        await storage.savePreset(preset);
        store.customPresets.push(preset);
        this.render();
        this.onToast(`Saved "${name}"`, 'success');
      });
      this.bodyEl.appendChild(savePresetBtn);

      store.customPresets.filter(p => p.kind === 'color').forEach(p => {
        const row = document.createElement('div');
        row.className = 'project-card';
        row.innerHTML = `<div class="project-meta"><h4>${p.name}</h4><p>Color Grading Preset</p></div><button class="btn-neon btn-sm">Apply</button>`;
        row.querySelector('button').addEventListener('click', () => {
          clip.color = deepClone(p.color);
          store.commitSnapshot('apply-color-preset');
          this.render();
        });
        this.bodyEl.appendChild(row);
      });
    }
  }

  _renderSharpen(clip) {
    this.titleEl.textContent = 'S-Sharpen Studio';
    this.resetBtn.classList.remove('hidden');
    this.resetBtn.onclick = () => {
      clip.sharpen = { ...defaultSharpen(), enabled: true };
      store.commitSnapshot('sharpen-reset');
      this.render();
    };

    const s = clip.sharpen;
    const headerCard = document.createElement('div');
    headerCard.className = 'settings-card';
    headerCard.innerHTML = `
      <label class="setting-row">
        <div><strong>Enable S-Sharpen Engine</strong><small>Multi-band GPU detail & edge sharpening</small></div>
        <input id="sh-enable" type="checkbox" class="studio-switch" ${s.enabled ? 'checked' : ''} />
      </label>
      <label class="setting-row">
        <div><strong>Before / After Split Preview</strong><small>Drag cyan bar on preview canvas</small></div>
        <input id="sh-compare" type="checkbox" class="studio-switch" ${store.compareWipe.active ? 'checked' : ''} />
      </label>
    `;
    headerCard.querySelector('#sh-enable').addEventListener('change', (e) => {
      s.enabled = e.target.checked;
      store.commitSnapshot('sharpen-toggle');
    });
    headerCard.querySelector('#sh-compare').addEventListener('change', (e) => {
      store.compareWipe.active = e.target.checked;
      document.getElementById('compare-wipe-bar')?.classList.toggle('hidden', !e.target.checked);
      this.onRenderPreview();
    });
    this.bodyEl.appendChild(headerCard);

    const sliders = [
      ['intensity', 'Sharpen Intensity', 0, 1.5, 0.45],
      ['structure', 'Structure', 0, 1.5, 0.25],
      ['fineDetails', 'Fine Details', 0, 1.5, 0.35],
      ['texture', 'Texture', 0, 1.5, 0.2],
      ['edgeEnhance', 'Edge Enhancement', 0, 1.5, 0.3],
      ['colorSharpen', 'Color Sharpening', 0, 1.5, 0.15],
      ['rgbR', 'RGB Control — Red', 0, 2.0, 1.0],
      ['rgbG', 'RGB Control — Green', 0, 2.0, 1.0],
      ['rgbB', 'RGB Control — Blue', 0, 2.0, 1.0],
      ['redSharpen', 'Red Hue Sharpen', 0, 1.5, 0.0],
      ['blueSharpen', 'Blue Hue Sharpen', 0, 1.5, 0.0],
      ['greenSharpen', 'Green Hue Sharpen', 0, 1.5, 0.0],
      ['yellowSharpen', 'Yellow Hue Sharpen', 0, 1.5, 0.0],
      ['orangeSharpen', 'Orange Hue Sharpen', 0, 1.5, 0.0],
      ['pinkSharpen', 'Pink Hue Sharpen', 0, 1.5, 0.0],
      ['masking', 'Sharpen Masking', 0, 1.0, 0.15],
      ['noiseControl', 'Noise Control', 0, 1.0, 0.25],
    ];
    sliders.forEach(([key, label, min, max, def]) => {
      this.bodyEl.appendChild(createSliderRow({
        label, value: s[key] ?? def, min, max, step: 0.01, defaultValue: def,
        onInput: v => { s[key] = v; if (!s.enabled) s.enabled = true; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('sharpen'),
      }));
    });
  }

  _renderGlass(clip) {
    this.titleEl.textContent = 'Glass Effects Studio';
    this.resetBtn.classList.remove('hidden');
    this.resetBtn.onclick = () => {
      clip.glass = { ...defaultGlass(), enabled: true };
      store.commitSnapshot('glass-reset');
      this.render();
    };

    const g = clip.glass;
    const card = document.createElement('div');
    card.className = 'settings-card';
    card.innerHTML = `
      <label class="setting-row">
        <div><strong>Enable Glass FX</strong><small>Refraction, frost, Voronoi shatter & specular</small></div>
        <input id="gl-enable" type="checkbox" class="studio-switch" ${g.enabled ? 'checked' : ''} />
      </label>
      <label class="setting-row">
        <div><strong>Animated Refraction</strong><small>Live glass shimmer over time</small></div>
        <input id="gl-anim" type="checkbox" class="studio-switch" ${g.animated ? 'checked' : ''} />
      </label>
      <label class="setting-row">
        <span>Glass Overlay Tint</span>
        <input id="gl-tint" type="color" value="${g.overlayTint || '#7dd3fc'}" style="width:44px;height:36px;border:none;background:none" />
      </label>
    `;
    card.querySelector('#gl-enable').addEventListener('change', e => { g.enabled = e.target.checked; store.commitSnapshot('glass'); });
    card.querySelector('#gl-anim').addEventListener('change', e => { g.animated = e.target.checked; store.commitSnapshot('glass'); });
    card.querySelector('#gl-tint').addEventListener('input', e => { g.overlayTint = e.target.value; g.enabled = true; this.onRenderPreview(); });
    this.bodyEl.appendChild(card);

    [
      ['blur', 'Glass Blur', 0, 1, 0.35],
      ['refraction', 'Refraction Distortion', 0, 1.5, 0.45],
      ['frost', 'Frosted Glass', 0, 1.5, 0.2],
      ['glassBreak', 'Glass Break (Shatter)', 0, 1.0, 0.0],
      ['reflection', 'Glass Reflection', 0, 1.5, 0.35],
      ['overlayAlpha', 'Glass Overlay Alpha', 0, 0.85, 0.15],
      ['transparency', 'Transparency Mix', 0, 1.0, 0.85],
      ['distortion', 'Distortion Strength', 0, 1.5, 0.4],
      ['highlight', 'Highlight Specular', 0, 1.5, 0.45],
      ['shadow', 'Edge Shadow Depth', 0, 1.5, 0.25],
      ['animateSpeed', 'Animation Speed', 0, 2.0, 0.5],
    ].forEach(([key, label, min, max, def]) => {
      this.bodyEl.appendChild(createSliderRow({
        label, value: g[key] ?? def, min, max, step: 0.01, defaultValue: def,
        onInput: v => { g[key] = v; if (!g.enabled) g.enabled = true; this.onRenderPreview(); },
        onChange: () => store.commitSnapshot('glass'),
      }));
    });
  }

  _renderMotion(clip) {
    this.titleEl.textContent = 'Keyframes & Motion Graph';
    const localTime = Math.max(0, Math.min(clip.duration, store.playhead - clip.startTime));

    const propTabs = document.createElement('div');
    propTabs.className = 'tabs-row';
    [['x', 'Pos X'], ['y', 'Pos Y'], ['scale', 'Scale'], ['rotation', 'Rotate'], ['opacity', 'Opacity']].forEach(([p, lbl]) => {
      const b = document.createElement('button');
      b.className = `tab-pill ${this.motionProp === p ? 'active' : ''}`;
      b.textContent = `${lbl} (${(clip.keyframes[p] || []).length})`;
      b.addEventListener('click', () => { this.motionProp = p; this.render(); });
      propTabs.appendChild(b);
    });
    this.bodyEl.appendChild(propTabs);

    const limits = {
      x: [-1, 1, 0.01, 0],
      y: [-1, 1, 0.01, 0],
      scale: [0.1, 3.0, 0.01, 1],
      rotation: [-360, 360, 1, 0],
      opacity: [0, 1, 0.01, 1],
    }[this.motionProp];

    const addKfRow = document.createElement('div');
    addKfRow.className = 'hero-cta-row';
    addKfRow.innerHTML = `
      <button id="btn-add-kf" class="btn-neon btn-sm">+ Keyframe @ ${localTime.toFixed(2)}s</button>
      <button id="btn-clr-kf" class="btn-ghost btn-sm">Clear ${this.motionProp.toUpperCase()} Keys</button>
    `;
    addKfRow.querySelector('#btn-add-kf').addEventListener('click', () => {
      upsertKeyframe(clip, this.motionProp, localTime, clip.transform[this.motionProp], 'easeInOut');
      store.commitSnapshot('add-kf');
      this.onRenderTimeline();
      this.render();
    });
    addKfRow.querySelector('#btn-clr-kf').addEventListener('click', () => {
      clip.keyframes[this.motionProp] = [];
      store.commitSnapshot('clr-kf');
      this.onRenderTimeline();
      this.render();
    });
    this.bodyEl.appendChild(addKfRow);

    this.bodyEl.appendChild(createSliderRow({
      label: `Current ${this.motionProp.toUpperCase()}`,
      value: clip.transform[this.motionProp],
      min: limits[0], max: limits[1], step: limits[2], defaultValue: limits[3],
      onInput: v => {
        clip.transform[this.motionProp] = v;
        if ((clip.keyframes[this.motionProp] || []).length > 0) {
          upsertKeyframe(clip, this.motionProp, localTime, v, 'easeInOut');
        }
        this.onRenderPreview();
      },
      onChange: () => { store.commitSnapshot('transform'); this.onRenderTimeline(); },
    }));

    this.bodyEl.appendChild(createSliderRow({
      label: 'Anchor X', value: clip.transform.anchorX ?? 0.5, min: 0, max: 1, step: 0.01, defaultValue: 0.5,
      onInput: v => { clip.transform.anchorX = v; this.onRenderPreview(); },
      onChange: () => store.commitSnapshot('anchor'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Anchor Y', value: clip.transform.anchorY ?? 0.5, min: 0, max: 1, step: 0.01, defaultValue: 0.5,
      onInput: v => { clip.transform.anchorY = v; this.onRenderPreview(); },
      onChange: () => store.commitSnapshot('anchor'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Motion Blur', value: clip.motionBlur || 0, min: 0, max: 1, step: 0.01, defaultValue: 0,
      onInput: v => { clip.motionBlur = v; this.onRenderPreview(); },
      onChange: () => store.commitSnapshot('motion-blur'),
    }));

    // Bezier Graph Editor for active keyframe
    const kfList = clip.keyframes[this.motionProp] || [];
    if (kfList.length > 0) {
      const targetKf = kfList.reduce((best, cur) =>
        Math.abs(cur.time - localTime) < Math.abs(best.time - localTime) ? cur : best, kfList[0]
      );
      if (!targetKf.bezier) targetKf.bezier = [...EASING_PRESETS.easeInOut];

      const graphCard = document.createElement('div');
      graphCard.className = 'curve-canvas-wrap';
      graphCard.innerHTML = `
        <div style="width:100%;display:flex;justify-content:space-between;align-items:center">
          <strong style="font-size:12px">Graph Editor (Key @ ${targetKf.time.toFixed(2)}s)</strong>
          <select id="kf-easing-sel" class="studio-select">
            ${[...Object.keys(EASING_PRESETS), 'bounce', 'elastic'].map(e =>
              `<option value="${e}" ${targetKf.easing === e ? 'selected' : ''}>${e}</option>`
            ).join('')}
          </select>
        </div>
        <canvas id="bezier-graph-canvas"></canvas>
      `;
      this.bodyEl.appendChild(graphCard);
      const graphWidget = mountBezierGraphEditor(
        graphCard.querySelector('#bezier-graph-canvas'),
        () => targetKf.bezier,
        () => { targetKf.easing = 'custom'; this.onRenderPreview(); },
        () => store.commitSnapshot('bezier')
      );
      graphCard.querySelector('#kf-easing-sel').addEventListener('change', (e) => {
        targetKf.easing = e.target.value;
        if (EASING_PRESETS[e.target.value]) {
          targetKf.bezier = [...EASING_PRESETS[e.target.value]];
          graphWidget.redraw();
        }
        store.commitSnapshot('easing');
      });
    }

    // Preset Animations
    const preHead = document.createElement('strong');
    preHead.style.fontSize = '12px';
    preHead.textContent = 'One-Tap Preset Animations';
    this.bodyEl.appendChild(preHead);
    const preGrid = document.createElement('div');
    preGrid.className = 'fx-grid';
    ANIMATION_PRESETS.forEach(ap => {
      const b = document.createElement('button');
      b.className = 'fx-card';
      b.innerHTML = `<strong>${ap.name}</strong><small>Auto Keyframes</small>`;
      b.addEventListener('click', () => {
        ap.apply(clip);
        store.commitSnapshot('anim-preset');
        this.onRenderTimeline();
        this.onRenderPreview();
        this.render();
        this.onToast(`Applied "${ap.name}"`, 'success');
      });
      preGrid.appendChild(b);
    });
    this.bodyEl.appendChild(preGrid);
  }

  _renderAudio(clip) {
    this.titleEl.textContent = 'Audio Editor & Mixer';
    const importBtn = document.createElement('button');
    importBtn.className = 'btn-neon btn-sm';
    importBtn.textContent = '+ Import Music / Sound FX';
    importBtn.addEventListener('click', () => this.onTriggerMediaImport());
    this.bodyEl.appendChild(importBtn);

    const target = clip && (clip.type === 'audio' || clip.type === 'video')
      ? clip
      : store.project.clips.find(c => c.type === 'audio' || c.type === 'video');

    if (!target) {
      this.bodyEl.innerHTML += '<div class="empty-state-card">Import an audio or video track to mix volume, fades, and EQ.</div>';
      return;
    }

    const card = document.createElement('div');
    card.className = 'settings-card';
    card.innerHTML = `
      <h3>Mixing: ${target.name}</h3>
      <label class="setting-row">
        <span>Mute Clip</span>
        <input id="aud-mute" type="checkbox" class="studio-switch" ${target.muted ? 'checked' : ''} />
      </label>
    `;
    card.querySelector('#aud-mute').addEventListener('change', e => {
      target.muted = e.target.checked;
      store.commitSnapshot('audio-mute');
    });
    this.bodyEl.appendChild(card);

    this.bodyEl.appendChild(createSliderRow({
      label: 'Volume', value: target.volume ?? 1, min: 0, max: 2, step: 0.02, defaultValue: 1,
      format: v => `${Math.round(v * 100)}%`,
      onInput: v => { target.volume = v; },
      onChange: () => store.commitSnapshot('audio-vol'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Fade In', value: target.fadeIn || 0, min: 0, max: 5, step: 0.05, defaultValue: 0,
      format: v => `${v.toFixed(2)}s`,
      onInput: v => { target.fadeIn = v; },
      onChange: () => store.commitSnapshot('audio-fade'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Fade Out', value: target.fadeOut || 0, min: 0, max: 5, step: 0.05, defaultValue: 0,
      format: v => `${v.toFixed(2)}s`,
      onInput: v => { target.fadeOut = v; },
      onChange: () => store.commitSnapshot('audio-fade'),
    }));

    const fx = target.audioFx || (target.audioFx = { eqLow: 0, eqHigh: 0, echoMix: 0, reverbMix: 0 });
    this.bodyEl.appendChild(createSliderRow({
      label: 'Bass Boost (Low EQ)', value: fx.eqLow || 0, min: -12, max: 12, step: 0.5, defaultValue: 0,
      format: v => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`,
      onInput: v => { fx.eqLow = v; },
      onChange: () => store.commitSnapshot('audio-fx'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Clarity (High EQ)', value: fx.eqHigh || 0, min: -12, max: 12, step: 0.5, defaultValue: 0,
      format: v => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`,
      onInput: v => { fx.eqHigh = v; },
      onChange: () => store.commitSnapshot('audio-fx'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Echo Delay Mix', value: fx.echoMix || 0, min: 0, max: 1, step: 0.02, defaultValue: 0,
      onInput: v => { fx.echoMix = v; },
      onChange: () => store.commitSnapshot('audio-fx'),
    }));
    this.bodyEl.appendChild(createSliderRow({
      label: 'Studio Reverb Mix', value: fx.reverbMix || 0, min: 0, max: 1, step: 0.02, defaultValue: 0,
      onInput: v => { fx.reverbMix = v; },
      onChange: () => store.commitSnapshot('audio-fx'),
    }));
  }

  _renderSpeed(clip) {
    this.titleEl.textContent = 'Clip Speed & Duration';
    const origSpd = clip.speed || 1;
    this.bodyEl.appendChild(createSliderRow({
      label: 'Playback Speed', value: origSpd, min: 0.25, max: 4.0, step: 0.05, defaultValue: 1.0,
      format: v => `${v.toFixed(2)}x`,
      onInput: v => {
        const ratio = (clip.speed || 1) / v;
        clip.speed = v;
        clip.duration = Math.max(0.2, Number((clip.duration * ratio).toFixed(3)));
        this.onRenderTimeline();
      },
      onChange: () => store.commitSnapshot('speed'),
    }));
  }
}
