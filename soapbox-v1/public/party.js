/* NICE BOX PARTY PHOTO BOOTH - no photo upload, CSP-compatible */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const canvas = $('partyCanvas');
  const input = $('photoInput');
  const zoomInput = $('zoomRange');
  const label = $('zoomLabel');
  const resetBtn = $('resetBtn');
  const downloadBtn = $('downloadBtn');
  const status = $('partyStatus');
  if (![canvas, input, zoomInput, label, resetBtn, downloadBtn, status].every(Boolean)) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) { status.textContent = '這個瀏覽器不支援照片合成。'; return; }
  const W = canvas.width, H = canvas.height;
  const frame = new Image();
  const pointers = new Map();
  let frameLoaded = false, photo = null, baseScale = 1, zoom = 1;
  let cx = W / 2, cy = H / 2, lastMid = null, lastDist = 0;
  const note = text => { status.textContent = text; };
  const midpoint = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
  const point = e => {
    const r = canvas.getBoundingClientRect();
    return {x:(e.clientX-r.left)*W/r.width,y:(e.clientY-r.top)*H/r.height};
  };
  function constrain() {
    if (!photo) return;
    const w = photo.naturalWidth * baseScale * zoom;
    const h = photo.naturalHeight * baseScale * zoom;
    cx = Math.max(W-w/2,Math.min(w/2,cx));
    cy = Math.max(H-h/2,Math.min(h/2,cy));
  }
  function render() {
    ctx.fillStyle = '#070707';
    ctx.fillRect(0,0,W,H);
    if (photo) {
      const w = photo.naturalWidth * baseScale * zoom;
      const h = photo.naturalHeight * baseScale * zoom;
      ctx.drawImage(photo,cx-w/2,cy-h/2,w,h);
    }
    if (frameLoaded) ctx.drawImage(frame,0,0,W,H);
  }
  function setZoom(next,focus={x:W/2,y:H/2}) {
    if (!photo) return;
    const old = zoom;
    zoom = Math.max(1,Math.min(4,Number(next)||1));
    const ratio = zoom / old;
    cx = focus.x + (cx-focus.x)*ratio;
    cy = focus.y + (cy-focus.y)*ratio;
    constrain();
    zoomInput.value = String(zoom);
    label.textContent = `${Math.round(zoom*100)}%`;
    render();
  }
  function reset() {
    if (!photo) return;
    baseScale = Math.max(W/photo.naturalWidth,H/photo.naturalHeight);
    zoom = 1; cx=W/2; cy=H/2;
    zoomInput.value = '1'; label.textContent = '100%';
    constrain(); render();
  }
  frame.onload = () => {
    frameLoaded = true;
    downloadBtn.disabled = !photo;
    note(photo ? '照片已載入，可以拖曳或縮放。' : '相框已載入，請選擇照片。');
    render();
  };
  frame.onerror = () => { frameLoaded=false; downloadBtn.disabled=true; note('找不到派對相框，請檢查 assets/party-frame.png。'); };
  frame.src = '/assets/party-frame.png';

  // FileReader produces a data URL, permitted by this site's image-src CSP.
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { note('請選擇照片檔案。'); return; }
    if (file.size > 25*1024*1024) { note('照片太大，請選擇 25 MB 以下的照片。'); return; }
    note('正在讀取照片…');
    const reader = new FileReader();
    reader.onerror = () => note('讀取照片失敗，請換一張再試。');
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        photo=img;
        pointers.clear();lastMid=null;lastDist=0;
        reset();
        zoomInput.disabled=false;
        resetBtn.disabled=false;
        downloadBtn.disabled=!frameLoaded;
        note(frameLoaded ? '照片已載入！可拖曳、滑桿縮放或雙指縮放。' : '照片已載入，等待相框載入。');
      };
      img.onerror = () => note('此照片無法解碼，請改用 JPG、PNG 或 WebP。');
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  zoomInput.addEventListener('input', () => setZoom(zoomInput.value));
  resetBtn.addEventListener('click', () => {reset();note('已重設位置與縮放。');});
  canvas.addEventListener('pointerdown', e => {
    if (!photo) return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,point(e));
    const pts=[...pointers.values()];
    if (pts.length===1) { lastMid=pts[0];lastDist=0; }
    else if (pts.length===2) {lastMid=midpoint(pts[0],pts[1]);lastDist=distance(pts[0],pts[1]);}
  });
  canvas.addEventListener('pointermove', e => {
    if (!photo || !pointers.has(e.pointerId)) return;
    e.preventDefault(); pointers.set(e.pointerId,point(e));
    const pts=[...pointers.values()];
    if (pts.length===1) {
      const p=pts[0];
      if(lastMid){cx+=p.x-lastMid.x;cy+=p.y-lastMid.y;constrain();render();}
      lastMid=p;
    } else if(pts.length>=2) {
      const m=midpoint(pts[0],pts[1]),d=distance(pts[0],pts[1]);
      if(lastMid){cx+=m.x-lastMid.x;cy+=m.y-lastMid.y;}
      if(lastDist>0){setZoom(zoom*d/lastDist,m);}else{constrain();render();}
      lastMid=m;lastDist=d;
    }
  });
  function endPointer(e) {
    pointers.delete(e.pointerId);
    if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);
    const pts=[...pointers.values()];
    lastMid=pts.length===1?pts[0]:pts.length>=2?midpoint(pts[0],pts[1]):null;
    lastDist=pts.length>=2?distance(pts[0],pts[1]):0;
  }
  canvas.addEventListener('pointerup',endPointer);
  canvas.addEventListener('pointercancel',endPointer);
  canvas.addEventListener('lostpointercapture',e=>{pointers.delete(e.pointerId);if(!pointers.size){lastMid=null;lastDist=0;}});
  canvas.addEventListener('wheel',e=>{if(!photo)return;e.preventDefault();setZoom(zoom*(e.deltaY<0?1.08:1/1.08),point(e));},{passive:false});
  downloadBtn.addEventListener('click', () => {
    if(!photo || !frameLoaded){note('請先選擇照片並等相框載入。');return;}
    render();
    canvas.toBlob(blob => {
      if(!blob){note('圖片輸出失敗，請再試一次。');return;}
      const url=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=url;a.download=`nicebox-party-${Date.now()}.png`;
      document.body.appendChild(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),15000);
      note('圖片已產生，請查看瀏覽器下載清單。');
    },'image/png');
  });
  render();
})();
