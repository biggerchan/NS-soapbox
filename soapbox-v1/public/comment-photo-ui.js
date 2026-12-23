'use strict';
// NICE BOX 留言照片 UI：獨立擴充，原本的無照片留言仍由 app.js 處理。
(() => {
  const form = document.getElementById('commentForm');
  const list = document.getElementById('comments');
  const dialog = document.getElementById('threadDialog');
  if (!form || !list || !dialog) return;
  const textArea = document.getElementById('commentBody');
  let photo = null;
  let busy = false;
  let generation = 0;
  let renderQueued = false;

  const style = document.createElement('style');
  style.textContent = `
    #commentPhotoWrap {display:flex;flex-direction:column;gap:7px;margin:8px 0}
    #commentPhotoWrap label {font-size:13px;font-weight:700;cursor:pointer}
    #commentPhotoInput {max-width:100%;font-size:13px}
    #commentPhotoHelp {font-size:12px;color:#a7a7a7;line-height:1.55}
    #commentPhotoPreview {max-width:180px;max-height:160px;object-fit:contain;border:1px solid #777;border-radius:8px}
    .nicebox-comment-picture {max-width:230px;max-height:240px;width:auto;height:auto;object-fit:contain;border-radius:8px;display:block}
    .nicebox-comment-photo-btn {padding:0;border:0;background:transparent;cursor:zoom-in;margin:8px 0 0;display:block}
    #commentPhotoRemove {align-self:flex-start;font-size:12px;background:transparent;border:1px solid #777;border-radius:5px;color:inherit;padding:5px 9px}
  `;
  document.head.append(style);

  const wrap = document.createElement('div');
  wrap.id = 'commentPhotoWrap';
  const label = document.createElement('label');
  label.htmlFor = 'commentPhotoInput';
  label.textContent = '📷 附加照片（選填，最多 1 張）';
  const input = document.createElement('input');
  input.id = 'commentPhotoInput';
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  const help = document.createElement('span');
  help.id = 'commentPhotoHelp';
  help.textContent = '限 JPG、PNG、WebP，每張原圖最多 10 MB；會壓縮並清除拍攝資訊。請勿上傳個資或機密。';
  const preview = document.createElement('img');
  preview.id = 'commentPhotoPreview';
  preview.alt = '準備附加的照片';
  preview.hidden = true;
  const remove = document.createElement('button');
  remove.id = 'commentPhotoRemove';
  remove.type = 'button';
  remove.textContent = '移除照片';
  remove.hidden = true;
  wrap.append(label,input,help,preview,remove);
  form.insertBefore(wrap,form.querySelector('.actions'));
  const submit = form.querySelector('button[type="submit"]');

  function clearPhoto() {
    photo = null;
    input.value = '';
    preview.removeAttribute('src');
    preview.hidden = true;
    remove.hidden = true;
  }
  remove.addEventListener('click',clearPhoto);
  dialog.addEventListener('close',clearPhoto);

  function message(text) {
    const toast = document.getElementById('toast');
    if (!toast) return window.alert(text);
    toast.textContent = text;
    toast.classList.add('show');
    clearTimeout(message.timer);
    message.timer = setTimeout(() => toast.classList.remove('show'),3500);
  }

  input.addEventListener('change',async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (busy) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 10000000) {
      clearPhoto();return message('只接受 10 MB 以下的 JPG、PNG、WebP 照片。');
    }
    busy=true;submit.disabled=true;
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const scale = Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1,Math.round(bitmap.width*scale));
        canvas.height = Math.max(1,Math.round(bitmap.height*scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw Error('無法處理圖片。');
        ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
        const encoded = canvas.toDataURL('image/jpeg',0.8);
        if (encoded.length > 2800000) throw Error('圖片壓縮後仍太大，請換一張。');
        photo = encoded;
        preview.src = encoded;
        preview.hidden = false;
        remove.hidden = false;
      } finally { bitmap.close(); }
    } catch (e) {clearPhoto();message(e.message || '無法讀取照片，請換一張。');}
    finally {busy=false;submit.disabled=false;}
  });

  // capture 僅攔截「有附照片」的留言，無照片的留言仍走舊版 API。
  form.addEventListener('submit',async event => {
    if (!photo && !busy) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (busy) return message('照片處理中，請稍候。');
    const id = state.activeId;
    const body = textArea.value.trim();
    if (body.length < 2 || body.length > 500) return message('留言文字需要 2–500 字。');
    submit.disabled=true;
    try {
      const response = await fetch(`/api/posts/${id}/photo-comments`,{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({body,image:photo})
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || '發布失敗。');
      textArea.value='';clearPhoto();
      await loadComments();await load();
      message('照片留言已發布。');
    } catch(e) {message(e.message || '發布失敗。');}
    finally {submit.disabled=false;}
  },true);

  // 原本的 app.js 會自己繪製留言；這裡只為有附圖的留言補上照片。
  async function decorateComments() {
    const cards = [...list.children].filter(e => e.classList.contains('comment'));
    if (!cards.length) return;
    const seq = ++generation;
    const postId = state.activeId;
    try {
      const response = await fetch(`/api/posts/${postId}/comment-photo-index`,{cache:'no-store'});
      if (!response.ok) return;
      const data=await response.json();
      if (seq !== generation || state.activeId !== postId) return;
      // 原留言 API 和照片索引都依 created_at 升冪排列（同為 LIMIT 300）。
      if (!Array.isArray(data.comments) || data.comments.length !== cards.length) return;
      data.comments.forEach((item,i) => {
        if (!item.has_photo || cards[i].dataset.photoFor === String(item.id)) return;
        const button=document.createElement('button');
        button.className='nicebox-comment-photo-btn';
        button.type='button';
        button.setAttribute('aria-label','放大留言照片');
        const img=document.createElement('img');
        img.className='nicebox-comment-picture';
        img.loading='lazy';
        img.alt='留言附加照片';
        img.src=`/api/comment-photos/${item.id}`;
        button.append(img);
        button.addEventListener('click',()=>{
          const large=document.getElementById('largePhoto');
          large.src=img.src;
          document.getElementById('photoDialog').showModal();
        });
        cards[i].append(button);
        cards[i].dataset.photoFor=String(item.id);
      });
    } catch (e) {console.warn('留言照片載入失敗',e);}
  }
  const observer=new MutationObserver(mutations => {
    if (!mutations.some(m=>m.type==='childList' && m.target===list)) return;
    generation++;
    if (renderQueued) return;
    renderQueued=true;
    queueMicrotask(()=>{renderQueued=false;decorateComments();});
  });
  observer.observe(list,{childList:true});
})();
