/* NICE BOX PARTY PHOTO BOOTH — browser-only photo composer */
(() => {
  'use strict';

  const canvas = document.getElementById('partyCanvas');
  const photoInput = document.getElementById('photoInput');
  const zoomRange = document.getElementById('zoomRange');
  const zoomLabel = document.getElementById('zoomLabel');
  const resetBtn = document.getElementById('resetBtn');
  const downloadBtn = document.getElementById('downloadBtn');
  const status = document.getElementById('partyStatus');
  if (!canvas || !photoInput || !zoomRange || !zoomLabel || !resetBtn || !downloadBtn || !status) return;

  const W = 1080;
  const H = 1920;
  const ctx = canvas.getContext('2d');
  if (!ctx) { status.textContent = '此瀏覽器不支援照片編輯功能。'; return; }
  const frame = new Image();
  const pointers = new Map();
  let frameReady = false;
  let photo = null;
  let photoUrl = null;
  let fitScale = 1;
  let zoom = 1;
  let centerX = W / 2;
  let centerY = H / 2;
  let lastPoint = null;
  let lastPinchDistance = null;

  function message(text) { status.textContent = text; }

  // The frame sits over the photo; its transparent regions reveal the picture.
  frame.onload = () => {
    if (frame.naturalWidth !== W || frame.naturalHeight !== H) {
      message('提醒：相框不是 1080 × 1920，將依輸出比例調整。');
    } else if (!photo) {
      message('先選擇一張照片，就可以開始編輯。');
    }
    frameReady = true;
    downloadBtn.disabled = !photo;
    render();
  };
  frame.onerror = () => {
    frameReady = false;
    downloadBtn.disabled = true;
    message('找不到相框圖片，請確認 /assets/party-frame.png 已上傳至正確資料夾。');
    render();
  };
  frame.src = '/assets/party-frame.png';

  function boundPosition() {
    if (!photo) return;
    const w = photo.naturalWidth * fitScale * zoom;
    const h = photo.naturalHeight * fitScale * zoom;
    // Prevent black gaps appearing around the photograph.
    centerX = Math.min(w / 2, Math.max(W - w / 2, centerX));
    centerY = Math.min(h / 2, Math.max(H - h / 2, centerY));
  }

  function render() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0b0b0b';
    ctx.fillRect(0, 0, W, H);
    if (photo) {
      const w = photo.naturalWidth * fitScale * zoom;
      const h = photo.naturalHeight * fitScale * zoom;
      ctx.drawImage(photo, centerX - w / 2, centerY - h / 2, w, h);
    }
    if (frameReady) ctx.drawImage(frame, 0, 0, W, H);
  }

  function setZoom(next, focusX = W / 2, focusY = H / 2) {
    if (!photo) return;
    const oldZoom = zoom;
    zoom = Math.min(4, Math.max(1, next));
    const ratio = zoom / oldZoom;
    centerX = focusX + (centerX - focusX) * ratio;
    centerY = focusY + (centerY - focusY) * ratio;
    boundPosition();
    zoomRange.value = String(zoom);
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    render();
  }

  function reset() {
    if (!photo) return;
    fitScale = Math.max(W / photo.naturalWidth, H / photo.naturalHeight);
    centerX = W / 2;
    centerY = H / 2;
    zoom = 1;
    zoomRange.value = '1';
    zoomLabel.textContent = '100%';
    render();
  }

  photoInput.addEventListener('change', async () => {
    const file = photoInput.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { message('請選擇 JPG、PNG 或 WebP 照片。'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = url;
      photo = img;
      pointers.clear();
      lastPoint = null;
      lastPinchDistance = null;
      reset();
      zoomRange.disabled = false;
      resetBtn.disabled = false;
      downloadBtn.disabled = !frameReady;
      message(frameReady ? '照片已載入！拖曳移動，滑桿或雙指縮放。' : '照片已載入，正在等候相框載入。');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      message('照片無法開啟，請改用 JPG、PNG 或 WebP。');
    };
    img.src = url;
  });

  zoomRange.addEventListener('input', () => setZoom(Number(zoomRange.value)));
  resetBtn.addEventListener('click', () => { reset(); message('已重設照片位置與大小。'); });

  function locate(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / rect.width * W,
      y: (event.clientY - rect.top) / rect.height * H
    };
  }
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const midpoint = (a, b) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2});

  canvas.addEventListener('pointerdown', e => {
    if (!photo) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, locate(e));
    if (pointers.size === 1) {
      lastPoint = [...pointers.values()][0];
      lastPinchDistance = null;
    } else if (pointers.size === 2) {
      const [a,b] = [...pointers.values()];
      lastPoint = midpoint(a,b);
      lastPinchDistance = distance(a,b);
    }
  });

  canvas.addEventListener('pointermove', e => {
    if (!photo || !pointers.has(e.pointerId)) return;
    e.preventDefault();
    pointers.set(e.pointerId, locate(e));
    const pts = [...pointers.values()];
    if (pts.length === 1) {
      const p = pts[0];
      if (lastPoint) {
        centerX += p.x - lastPoint.x;
        centerY += p.y - lastPoint.y;
        boundPosition();
        render();
      }
      lastPoint = p;
    } else if (pts.length >= 2) {
      const [a,b] = pts;
      const mid = midpoint(a,b);
      const dist = distance(a,b);
      if (lastPoint) {
        centerX += mid.x - lastPoint.x;
        centerY += mid.y - lastPoint.y;
      }
      if (lastPinchDistance && lastPinchDistance > 0) {
        setZoom(zoom * dist / lastPinchDistance, mid.x, mid.y);
      } else {
        boundPosition();
        render();
      }
      lastPoint = mid;
      lastPinchDistance = dist;
    }
  });

  function stopPointer(e) {
    pointers.delete(e.pointerId);
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    const pts = [...pointers.values()];
    lastPoint = pts.length ? pts[0] : null;
    lastPinchDistance = null;
  }
  canvas.addEventListener('pointerup', stopPointer);
  canvas.addEventListener('pointercancel', stopPointer);
  canvas.addEventListener('lostpointercapture', e => {
    pointers.delete(e.pointerId);
    if (!pointers.size) { lastPoint = null; lastPinchDistance = null; }
  });

  canvas.addEventListener('wheel', e => {
    if (!photo) return;
    e.preventDefault();
    const p = locate(e);
    setZoom(zoom * (e.deltaY < 0 ? 1.07 : 1/1.07), p.x, p.y);
  }, {passive:false});

  downloadBtn.addEventListener('click', () => {
    if (!photo || !frameReady) { message('請先選擇照片，並確認相框已載入。'); return; }
    render();
    canvas.toBlob(blob => {
      if (!blob) { message('圖片輸出失敗，請再試一次。'); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `nicebox-party-${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      message('合成圖已產生。如手機沒有自動儲存，請查看下載項目。');
    }, 'image/png');
  });

  window.addEventListener('pagehide', () => { if (photoUrl) URL.revokeObjectURL(photoUrl); });
  render();
})();
