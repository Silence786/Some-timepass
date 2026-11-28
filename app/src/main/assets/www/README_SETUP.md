# SILENT MOTION STUDIO — Architecture & Running Guide

## Structure
- **Android Host (`app/src/main/java/com/example/MainActivity.kt`)**:
  - Edge-to-edge Jetpack Compose shell hosting a hardware-accelerated `WebView`.
  - Serves bundled web modules over `https://appassets.local/` using `shouldInterceptRequest` so ES6 modules, WebGL2, Web Audio API, and IndexedDB run in a secure context with zero CORS issues.
  - Connects `WebChromeClient.onShowFileChooser` to Android's zero-permission System File Picker (`OpenMultipleDocuments` / `OpenDocument`).
  - Exposes `AndroidBridge` for chunked `MediaStore` export saving (`Movies/SilentMotionStudio`, `Pictures/SilentMotionStudio`, `Downloads/SilentMotionStudio`), `FileProvider` share sheet, and haptic feedback.
- **Web Studio (`app/src/main/assets/www/`)**:
  - `index.html` & `styles/studio.css`: Mobile-first obsidian dark UI with Home, Projects, Settings, Editor, Inspector Sheets, and Export Modal.
  - `js/core/state.js`: Reactive store with Undo/Redo snapshots, project/clip schemas, and aspect ratios (`9:16`, `16:9`, `1:1`, `4:5`).
  - `js/core/storage.js`: IndexedDB (`SilentMotionStudioDB`) persistence for projects, media Blobs, custom presets, `.cube` LUTs, and crash-recovery autosave drafts.
  - `js/core/media.js`: Multi-file importer, thumbnail strip generator, Web Audio API waveform peak analyzer, and `.cube` 3D LUT parser.
  - `js/engine/shaders.js` & `js/engine/webglRenderer.js`: Multi-pass WebGL2 compositor with blend modes, SDF masks, 3-way color wheels, RGB curves, 3D LUTs, S-Sharpen studio (with Before/After wipe), Refractive/Voronoi Glass FX, and 20 modular FX kernels.
  - `js/engine/effectsCatalog.js`: 320+ parameterized effects across 50 categories.
  - `js/engine/animation.js`: Keyframe evaluator, Cubic Bezier solver, motion blur velocity, and preset animations.
  - `js/engine/audioEngine.js`: Web Audio API multitrack scheduler with fade envelopes, EQ, echo, reverb, and `MediaStreamAudioDestinationNode` export routing.
  - `js/engine/exporter.js`: Real Canvas/WebGL2 + Web Audio `MediaRecorder` export (720p/1080p/4K, MP4 with WebM fallback) + PNG/JPEG/WebP frame export.
