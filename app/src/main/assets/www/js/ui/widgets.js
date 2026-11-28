// Interactive Canvas Widgets: RGB Curves Editor, 3-Way Color Wheels, Cubic Bezier Graph Editor, and Slider Helper

export function createSliderRow({ label, value, min, max, step = 0.01, defaultValue = 0, format = v => v.toFixed(2), onInput, onChange, onReset }) {
  const wrap = document.createElement('div');
  wrap.className = 'slider-control';

  const head = document.createElement('div');
  head.className = 'slider-head';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  const right = document.createElement('div');
  right.className = 'slider-head-right';
  const valSpan = document.createElement('span');
  valSpan.className = 'slider-val';
  valSpan.textContent = format(value);
  const resetBtn = document.createElement('button');
  resetBtn.className = 'mini-reset';
  resetBtn.textContent = '↺';
  resetBtn.title = `Reset ${label}`;

  right.appendChild(valSpan);
  right.appendChild(resetBtn);
  head.appendChild(lbl);
  head.appendChild(right);

  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'studio-range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);

  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    valSpan.textContent = format(v);
    onInput?.(v);
  });
  input.addEventListener('change', () => {
    const v = parseFloat(input.value);
    onChange?.(v);
  });
  resetBtn.addEventListener('click', () => {
    input.value = String(defaultValue);
    valSpan.textContent = format(defaultValue);
    onReset ? onReset(defaultValue) : (onInput?.(defaultValue), onChange?.(defaultValue));
  });

  wrap.appendChild(head);
  wrap.appendChild(input);
  return wrap;
}

export function mountColorWheel(canvas, initialPos, onInput, onCommit) {
  const ctx = canvas.getContext('2d');
  const size = 164;
  canvas.width = size;
  canvas.height = size;
  const cx = size / 2;
  const cy = size / 2;
  const radius = size / 2 - 8;

  let pos = { x: initialPos?.x || 0, y: initialPos?.y || 0 };

  function draw() {
    ctx.clearRect(0, 0, size, size);
    // Color wheel spectrum
    for (let angle = 0; angle < 360; angle += 2) {
      const a0 = ((angle - 1) * Math.PI) / 180;
      const a1 = ((angle + 2) * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.closePath();
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(1, `hsl(${angle}, 90%, 55%)`);
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    // Thumb dot
    const tx = cx + pos.x * radius;
    const ty = cy - pos.y * radius;
    ctx.beginPath();
    ctx.arc(tx, ty, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#080a0f';
    ctx.fill();
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  let dragging = false;
  const updateFromPointer = (e) => {
    const rect = canvas.getBoundingClientRect();
    let nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    let ny = -(((e.clientY - rect.top) / rect.height - 0.5) * 2);
    const len = Math.hypot(nx, ny);
    if (len > 1) {
      nx /= len;
      ny /= len;
    }
    pos = { x: Number(nx.toFixed(3)), y: Number(ny.toFixed(3)) };
    draw();
    onInput?.(pos);
  };

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    updateFromPointer(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragging) updateFromPointer(e);
  });
  canvas.addEventListener('pointerup', () => {
    if (dragging) {
      dragging = false;
      onCommit?.(pos);
    }
  });
  canvas.addEventListener('dblclick', () => {
    pos = { x: 0, y: 0 };
    draw();
    onInput?.(pos);
    onCommit?.(pos);
  });

  draw();
  return {
    reset() {
      pos = { x: 0, y: 0 };
      draw();
    },
  };
}

export function mountRGBCurveEditor(canvas, pointsRef, channelColor = '#ffffff', onInput, onCommit) {
  const ctx = canvas.getContext('2d');
  const W = 300;
  const H = 190;
  canvas.width = W;
  canvas.height = H;
  const pad = 14;

  const toCanvas = ([x, y]) => [
    pad + x * (W - pad * 2),
    H - pad - y * (H - pad * 2),
  ];
  const fromCanvas = (cx, cy) => [
    Math.max(0, Math.min(1, (cx - pad) / (W - pad * 2))),
    Math.max(0, Math.min(1, 1 - (cy - pad) / (H - pad * 2))),
  ];

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#07090e';
    ctx.fillRect(0, 0, W, H);

    // Grid
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gx = pad + (i / 4) * (W - pad * 2);
      const gy = pad + (i / 4) * (H - pad * 2);
      ctx.beginPath(); ctx.moveTo(gx, pad); ctx.lineTo(gx, H - pad); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(W - pad, gy); ctx.stroke();
    }

    // Diagonal reference
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pad, H - pad);
    ctx.lineTo(W - pad, pad);
    ctx.stroke();
    ctx.setLineDash([]);

    const pts = [...pointsRef()].sort((a, b) => a[0] - b[0]);
    ctx.strokeStyle = channelColor;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const [cx, cy] = toCanvas(p);
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.stroke();

    pts.forEach(p => {
      const [cx, cy] = toCanvas(p);
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#080a0f';
      ctx.fill();
      ctx.strokeStyle = channelColor;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    });
  }

  let activeIdx = -1;
  canvas.addEventListener('pointerdown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * W;
    const cy = ((e.clientY - rect.top) / rect.height) * H;
    const pts = pointsRef();
    activeIdx = pts.findIndex(p => {
      const [px, py] = toCanvas(p);
      return Math.hypot(px - cx, py - cy) < 16;
    });
    if (activeIdx < 0 && pts.length < 7) {
      const [nx, ny] = fromCanvas(cx, cy);
      pts.push([Number(nx.toFixed(3)), Number(ny.toFixed(3))]);
      pts.sort((a, b) => a[0] - b[0]);
      activeIdx = pts.findIndex(p => Math.abs(p[0] - nx) < 0.01);
    }
    canvas.setPointerCapture(e.pointerId);
    draw();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (activeIdx < 0) return;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * W;
    const cy = ((e.clientY - rect.top) / rect.height) * H;
    const pts = pointsRef();
    const [nx, ny] = fromCanvas(cx, cy);
    if (activeIdx === 0) pts[0] = [0, Number(ny.toFixed(3))];
    else if (activeIdx === pts.length - 1) pts[activeIdx] = [1, Number(ny.toFixed(3))];
    else {
      const minX = pts[activeIdx - 1][0] + 0.03;
      const maxX = pts[activeIdx + 1][0] - 0.03;
      pts[activeIdx] = [Number(Math.max(minX, Math.min(maxX, nx)).toFixed(3)), Number(ny.toFixed(3))];
    }
    draw();
    onInput?.();
  });

  canvas.addEventListener('pointerup', () => {
    if (activeIdx >= 0) {
      activeIdx = -1;
      onCommit?.();
    }
  });

  draw();
  return { redraw: draw };
}

export function mountBezierGraphEditor(canvas, bezierRef, onInput, onCommit) {
  const ctx = canvas.getContext('2d');
  const W = 300;
  const H = 190;
  canvas.width = W;
  canvas.height = H;
  const padX = 24;
  const padY = 28;

  const toPt = (x, y) => [
    padX + x * (W - padX * 2),
    H - padY - y * (H - padY * 2),
  ];
  const fromPt = (cx, cy) => [
    Math.max(0, Math.min(1, (cx - padX) / (W - padX * 2))),
    Math.max(-0.35, Math.min(1.35, 1 - (cy - padY) / (H - padY * 2))),
  ];

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#07090e';
    ctx.fillRect(0, 0, W, H);

    // Frame box [0..1]
    const [x0, y0] = toPt(0, 0);
    const [x1, y1] = toPt(1, 1);
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.strokeRect(x0, y1, x1 - x0, y0 - y1);

    const b = bezierRef();
    const p1 = toPt(b[0], b[1]);
    const p2 = toPt(b[2], b[3]);

    // Handle arms
    ctx.strokeStyle = 'rgba(139, 92, 246, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(p2[0], p2[1]); ctx.stroke();

    // Cubic bezier curve
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(p1[0], p1[1], p2[0], p2[1], x1, y1);
    ctx.stroke();

    // Control handles
    [p1, p2].forEach((pt, idx) => {
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 8, 0, Math.PI * 2);
      ctx.fillStyle = idx === 0 ? '#00e5ff' : '#8b5cf6';
      ctx.fill();
      ctx.strokeStyle = '#080a0f';
      ctx.lineWidth = 2;
      ctx.stroke();
    });
  }

  let dragHandle = 0; // 1 or 2
  canvas.addEventListener('pointerdown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * W;
    const cy = ((e.clientY - rect.top) / rect.height) * H;
    const b = bezierRef();
    const p1 = toPt(b[0], b[1]);
    const p2 = toPt(b[2], b[3]);
    const d1 = Math.hypot(cx - p1[0], cy - p1[1]);
    const d2 = Math.hypot(cx - p2[0], cy - p2[1]);
    if (d1 < 22 || d2 < 22) {
      dragHandle = d1 <= d2 ? 1 : 2;
      canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragHandle) return;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * W;
    const cy = ((e.clientY - rect.top) / rect.height) * H;
    const [nx, ny] = fromPt(cx, cy);
    const b = bezierRef();
    if (dragHandle === 1) {
      b[0] = Number(nx.toFixed(2));
      b[1] = Number(ny.toFixed(2));
    } else {
      b[2] = Number(nx.toFixed(2));
      b[3] = Number(ny.toFixed(2));
    }
    draw();
    onInput?.(b);
  });
  canvas.addEventListener('pointerup', () => {
    if (dragHandle) {
      dragHandle = 0;
      onCommit?.(bezierRef());
    }
  });

  draw();
  return { redraw: draw };
}
