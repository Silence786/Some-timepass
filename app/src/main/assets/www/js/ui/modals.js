// Modals: New Project, Project Settings (Aspect Ratio, Rename, FPS, .smsproj Export), and Video/Image Export Modal

import { ASPECT_RATIOS, createNewProject, store } from '../core/state.js';
import {
  computeExportDimensions,
  exportCurrentFrameImage,
  exportTimelineVideo,
  probeSupportedVideoCodec,
  saveBlobToDevice,
} from '../engine/exporter.js';

export class ModalController {
  constructor({ onOpenProject, onToast }) {
    this.onOpenProject = onOpenProject;
    this.onToast = onToast;
    this.backdrop = document.getElementById('modal-backdrop');
    this.titleEl = document.getElementById('modal-title');
    this.bodyEl = document.getElementById('modal-body');
    this.closeBtn = document.getElementById('btn-modal-close');
    this.activeAbort = null;

    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop && !this.activeAbort) this.close();
    });
  }

  isOpen() {
    return !this.backdrop.classList.contains('hidden');
  }

  close() {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.backdrop.classList.add('hidden');
    this.bodyEl.innerHTML = '';
  }

  openNewProjectModal(defaultRatio = '9:16') {
    this.titleEl.textContent = 'New Studio Project';
    this.bodyEl.innerHTML = `
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Project Name</span>
        <input id="np-name" class="studio-input" value="Motion Project ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}" />
      </label>
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Canvas Aspect Ratio</span>
        <select id="np-ratio" class="studio-select">
          ${Object.entries(ASPECT_RATIOS).map(([k, v]) => `<option value="${k}" ${k === defaultRatio ? 'selected' : ''}>${v.label} (${v.width}×${v.height})</option>`).join('')}
        </select>
      </label>
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Frame Rate</span>
        <select id="np-fps" class="studio-select">
          <option value="24">24 fps (Cinema)</option>
          <option value="30" selected>30 fps (Standard)</option>
          <option value="60">60 fps (Smooth Motion)</option>
        </select>
      </label>
      <button id="np-create" class="btn-primary-lg" style="width:100%">Create & Open Editor</button>
    `;
    this.backdrop.classList.remove('hidden');

    this.bodyEl.querySelector('#np-create').addEventListener('click', () => {
      const name = this.bodyEl.querySelector('#np-name').value.trim() || 'Untitled Motion';
      const aspectRatio = this.bodyEl.querySelector('#np-ratio').value;
      const fps = parseInt(this.bodyEl.querySelector('#np-fps').value, 10) || 30;
      const proj = createNewProject({ name, aspectRatio, fps });
      this.close();
      this.onOpenProject(proj);
    });
  }

  openProjectSettingsModal() {
    const proj = store.project;
    if (!proj) return;
    this.titleEl.textContent = 'Project Settings';
    this.bodyEl.innerHTML = `
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Project Name</span>
        <input id="ps-name" class="studio-input" value="${escapeHtml(proj.name)}" />
      </label>
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Canvas Ratio</span>
        <select id="ps-ratio" class="studio-select">
          ${Object.entries(ASPECT_RATIOS).map(([k, v]) => `<option value="${k}" ${k === proj.aspectRatio ? 'selected' : ''}>${v.label}</option>`).join('')}
        </select>
      </label>
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Frame Rate</span>
        <select id="ps-fps" class="studio-select">
          ${[24, 30, 60].map(f => `<option value="${f}" ${f === proj.fps ? 'selected' : ''}>${f} fps</option>`).join('')}
        </select>
      </label>
      <label class="slider-control">
        <span style="font-size:12px;color:var(--text-secondary)">Canvas Background</span>
        <input id="ps-bg" type="color" value="${proj.bgColor || '#05070c'}" style="height:40px;width:100%;border:none;background:none" />
      </label>
      <div class="btn-stack">
        <button id="ps-save" class="btn-primary-lg">Apply Settings</button>
        <button id="ps-export-json" class="btn-secondary-lg">Save Backup (.smsproj)</button>
      </div>
    `;
    this.backdrop.classList.remove('hidden');

    this.bodyEl.querySelector('#ps-save').addEventListener('click', () => {
      proj.name = this.bodyEl.querySelector('#ps-name').value.trim() || proj.name;
      proj.aspectRatio = this.bodyEl.querySelector('#ps-ratio').value;
      proj.fps = parseInt(this.bodyEl.querySelector('#ps-fps').value, 10) || 30;
      proj.bgColor = this.bodyEl.querySelector('#ps-bg').value;
      store.commitSnapshot('project-settings');
      this.close();
      this.onToast('Project settings updated', 'success');
    });

    this.bodyEl.querySelector('#ps-export-json').addEventListener('click', async () => {
      try {
        const blob = new Blob([JSON.stringify(proj, null, 2)], { type: 'application/json' });
        const safe = (proj.name || 'project').replace(/[^a-z0-9_-]+/gi, '_');
        await saveBlobToDevice(blob, `${safe}.smsproj`, 'application/json', false);
        this.onToast('Project file saved (.smsproj)', 'success');
      } catch (err) {
        this.onToast(err.message || 'Failed to save project file', 'error');
      }
    });
  }

  openExportModal() {
    const proj = store.project;
    if (!proj) return;
    const mp4Probe = probeSupportedVideoCodec(true);
    const codecInfo = mp4Probe
      ? (mp4Probe.isMp4 ? `MP4 Supported (${mp4Probe.mimeType})` : `WebM Fallback (${mp4Probe.mimeType})`)
      : 'Video MediaRecorder unsupported on this WebView; Image Export ready';

    this.titleEl.textContent = 'Export Studio Render';
    this.bodyEl.innerHTML = `
      <div class="tabs-row">
        <button class="tab-pill active" data-exp-mode="video">Export Video</button>
        <button class="tab-pill" data-exp-mode="image">Export Frame Image</button>
      </div>

      <div id="exp-video-opts" class="btn-stack">
        <div class="diag-item"><span>Detected Encoder</span><strong>${escapeHtml(codecInfo)}</strong></div>
        <label class="slider-control">
          <span style="font-size:12px;color:var(--text-secondary)">Resolution</span>
          <select id="exp-res" class="studio-select">
            <option value="720p">720p HD</option>
            <option value="1080p" selected>1080p Full HD</option>
            <option value="4k">4K Ultra HD</option>
          </select>
        </label>
        <label class="slider-control">
          <span style="font-size:12px;color:var(--text-secondary)">Frame Rate</span>
          <select id="exp-fps" class="studio-select">
            <option value="24">24 fps</option>
            <option value="30" selected>30 fps</option>
            <option value="60">60 fps</option>
          </select>
        </label>
        <label class="slider-control">
          <span style="font-size:12px;color:var(--text-secondary)">Container Preference</span>
          <select id="exp-container" class="studio-select">
            <option value="mp4">MP4 (Auto WebM fallback if unsupported)</option>
            <option value="webm">WebM (VP9 / VP8)</option>
          </select>
        </label>
      </div>

      <div id="exp-image-opts" class="btn-stack hidden">
        <label class="slider-control">
          <span style="font-size:12px;color:var(--text-secondary)">Image Resolution</span>
          <select id="exp-img-res" class="studio-select">
            <option value="720p">720p</option>
            <option value="1080p" selected>1080p</option>
            <option value="4k">4K Ultra HD</option>
          </select>
        </label>
        <label class="slider-control">
          <span style="font-size:12px;color:var(--text-secondary)">Image Format</span>
          <select id="exp-img-fmt" class="studio-select">
            <option value="png">PNG (Lossless)</option>
            <option value="jpeg">JPEG (High Quality)</option>
            <option value="webp">WebP</option>
          </select>
        </label>
      </div>

      <label class="setting-row">
        <div><strong>Open Share Sheet</strong><small>Share immediately after saving to device</small></div>
        <input id="exp-share" type="checkbox" class="studio-switch" />
      </label>

      <div id="exp-progress-box" class="hidden">
        <div class="slider-head" style="margin-bottom:6px">
          <span id="exp-status-text">Rendering...</span>
          <span id="exp-pct-text" class="slider-val">0%</span>
        </div>
        <div class="progress-track"><div id="exp-progress-fill" class="progress-fill"></div></div>
      </div>

      <div id="exp-result-box" class="diag-item hidden"></div>

      <div class="hero-cta-row">
        <button id="exp-start-btn" class="btn-primary-lg" ${!mp4Probe ? 'data-no-video="1"' : ''}>Start Render</button>
        <button id="exp-cancel-btn" class="btn-secondary-lg hidden">Cancel</button>
      </div>
    `;
    this.backdrop.classList.remove('hidden');

    let mode = 'video';
    const videoBox = this.bodyEl.querySelector('#exp-video-opts');
    const imgBox = this.bodyEl.querySelector('#exp-image-opts');
    const startBtn = this.bodyEl.querySelector('#exp-start-btn');
    const cancelBtn = this.bodyEl.querySelector('#exp-cancel-btn');
    const progBox = this.bodyEl.querySelector('#exp-progress-box');
    const progFill = this.bodyEl.querySelector('#exp-progress-fill');
    const statusText = this.bodyEl.querySelector('#exp-status-text');
    const pctText = this.bodyEl.querySelector('#exp-pct-text');
    const resBox = this.bodyEl.querySelector('#exp-result-box');

    this.bodyEl.querySelectorAll('[data-exp-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (this.activeAbort) return;
        mode = btn.dataset.expMode;
        this.bodyEl.querySelectorAll('[data-exp-mode]').forEach(b => b.classList.toggle('active', b === btn));
        videoBox.classList.toggle('hidden', mode !== 'video');
        imgBox.classList.toggle('hidden', mode !== 'image');
      });
    });

    cancelBtn.addEventListener('click', () => {
      if (this.activeAbort) this.activeAbort.abort();
    });

    startBtn.addEventListener('click', async () => {
      if (proj.clips.length === 0) {
        this.onToast('Add at least one clip to the timeline before exporting.', 'error');
        return;
      }
      const share = this.bodyEl.querySelector('#exp-share').checked;
      resBox.classList.add('hidden');
      progBox.classList.remove('hidden');
      startBtn.disabled = true;

      if (mode === 'image') {
        const resKey = this.bodyEl.querySelector('#exp-img-res').value;
        const format = this.bodyEl.querySelector('#exp-img-fmt').value;
        const dims = computeExportDimensions(proj.aspectRatio, resKey);
        statusText.textContent = `Rendering ${dims.width}×${dims.height} ${format.toUpperCase()}...`;
        pctText.textContent = '50%';
        progFill.style.width = '50%';
        try {
          const out = await exportCurrentFrameImage({ project: proj, timeSec: store.playhead, resolution: resKey, format, share });
          pctText.textContent = '100%';
          progFill.style.width = '100%';
          statusText.textContent = 'Image exported!';
          resBox.innerHTML = `<span>Saved File</span><strong>${escapeHtml(out.location)}</strong>`;
          resBox.classList.remove('hidden');
          this.onToast('Image exported successfully!', 'success');
        } catch (err) {
          statusText.textContent = 'Export failed';
          resBox.innerHTML = `<span style="color:var(--rose)">Error</span><strong>${escapeHtml(err.message)}</strong>`;
          resBox.classList.remove('hidden');
          this.onToast(err.message, 'error');
        } finally {
          startBtn.disabled = false;
        }
        return;
      }

      // Video Export
      const resKey = this.bodyEl.querySelector('#exp-res').value;
      const fps = parseInt(this.bodyEl.querySelector('#exp-fps').value, 10) || 30;
      const preferMp4 = this.bodyEl.querySelector('#exp-container').value === 'mp4';
      const dims = computeExportDimensions(proj.aspectRatio, resKey);

      this.activeAbort = new AbortController();
      cancelBtn.classList.remove('hidden');
      statusText.textContent = `Encoding ${dims.width}×${dims.height} @ ${fps}fps...`;
      pctText.textContent = '0%';
      progFill.style.width = '0%';

      try {
        const out = await exportTimelineVideo({
          project: proj,
          resolution: resKey,
          fps,
          preferMp4,
          share,
          signal: this.activeAbort.signal,
          onProgress: ({ percent, status }) => {
            pctText.textContent = `${percent}%`;
            progFill.style.width = `${percent}%`;
            if (status) statusText.textContent = status;
          },
        });
        statusText.textContent = `Export Complete (${out.ext.toUpperCase()})`;
        resBox.innerHTML = `<span>Saved (${(out.sizeBytes / (1024 * 1024)).toFixed(2)} MB)</span><strong>${escapeHtml(out.location)}</strong>`;
        resBox.classList.remove('hidden');
        this.onToast('Video exported successfully!', 'success');
      } catch (err) {
        const cancelled = err.name === 'AbortError';
        statusText.textContent = cancelled ? 'Export Cancelled' : 'Export Failed';
        resBox.innerHTML = `<span style="color:var(--rose)">${cancelled ? 'Cancelled' : 'Error'}</span><strong>${escapeHtml(err.message)}</strong>`;
        resBox.classList.remove('hidden');
        if (!cancelled) this.onToast(err.message, 'error');
      } finally {
        this.activeAbort = null;
        startBtn.disabled = false;
        cancelBtn.classList.add('hidden');
      }
    });
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
