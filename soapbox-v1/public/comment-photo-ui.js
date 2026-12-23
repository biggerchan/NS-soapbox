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
    /* 精簡的留言附件工具列 */
    #commentPhotoWrap {display:flex;flex-direction:column;align-items:flex-start;gap:8px;margin:0;min-width:0}
    #threadDialog #commentPhotoPick {display:inline-flex!important;align-items:center!important;justify-content:center!important;flex:0 0 44px!important;box-sizing:border-box!important;width:44px!important;height:44px!important;min-width:44px!important;min-height:44px!important;max-width:44px!important;max-height:44px!important;margin:0!important;padding:0!important;border:1px solid #777!important;border-radius:10px!important;background:#252525!important;color:#ffe500!important;font-size:23px!important;font-weight:normal!important;line-height:1!important;white-space:nowrap!important;vertical-align:middle!important;opacity:1!important;visibility:visible!important;cursor:pointer!important;appearance:none!important;-webkit-appearance:none!important}
    #commentPhotoPick:hover,#commentPhotoPick:focus-visible {border-color:#ffe500;background:#303030;outline-offset:2px}
    #threadDialog #commentPhotoPick .nicebox-camera-glyph {display:block!important;width:auto!important;height:auto!important;max-width:none!important;max-height:none!important;padding:0!important;margin:0!important;color:#ffe500!important;font-size:23px!important;line-height:1!important;overflow:visible!important}
    #commentPhotoInput {display:none!important}
    #commentPhotoDetails {display:flex;align-items:center;gap:9px;flex-wrap:wrap;max-width:100%}
    #commentPhotoDetails[hidden],#commentPhotoPreview[hidden],#commentPhotoRemove[hidden] {display:none!important}
    #commentPhotoPreview {width:auto!important;height:auto!important;max-width:min(120px,100%)!important;max-height:100px!important;object-fit:contain!important;border:1px solid #666;border-radius:8px}
    #commentPhotoRemove {font-size:12px;background:transparent;border:1px solid #777;border-radius:7px;color:inherit;padding:7px 10px;cursor:pointer}
    /* 留言區圖片一律限制在卡片內，避免出現圖片自身的捲軸 */
    #threadDialog #comments,#threadDialog .comment {min-width:0;max-width:100%;overflow-wrap:anywhere}
    #threadDialog #comments img,#threadDialog .comment img,#threadDialog #threadPost img {display:block;max-width:100%!important;max-height:240px!important;width:auto!important;height:auto!important;object-fit:contain!important;overflow:clip}
    #threadDialog .nicebox-comment-photo-btn {display:block;width:fit-content;max-width:100%;padding:0;border:0;background:transparent;cursor:zoom-in;margin:8px 0 0;overflow:visible}
    #threadDialog .nicebox-comment-picture {display:block;max-width:min(240px,100%)!important;max-height:220px!important;width:auto!important;height:auto!important;object-fit:contain!important;border-radius:8px}
    @media (max-width: 760px) {
      #threadDialog .nicebox-comment-picture {max-width:min(200px,100%)!important;max-height:200px!important}
    }
  `;
  document.head.append(style);

  const wrap = document.createElement('div');
  wrap.id = 'commentPhotoWrap';
  const pick = document.createElement('button');
  pick.id = 'commentPhotoPick';
  pick.type = 'button';
  pick.title = '附加照片（選填，最多 1 張；JPG、PNG、WebP，10 MB 以下）';
  pick.setAttribute('aria-label','附加一張照片');
  pick.innerHTML = '<span class="nicebox-camera-glyph" aria-hidden="true">📷</span>';
  // 確保既有頁面樣式不會將按鈕縮成小白方塊。
  pick.style.cssText = 'display:inline-flex!important;align-items:center!important;justify-content:center!important;width:44px!important;height:44px!important;min-width:44px!important;min-height:44px!important;padding:0!important;margin:0!important;background:#252525!important;border:1px solid #777!important;border-radius:10px!important;opacity:1!important;visibility:visible!important;cursor:pointer!important;';
  const input = document.createElement('input');
  input.id = 'commentPhotoInput';
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.hidden = true;
  const details = document.createElement('div');
  details.id = 'commentPhotoDetails';
  details.hidden = true;
  const preview = document.createElement('img');
  preview.id = 'commentPhotoPreview';
  preview.alt = '準備附加的照片';
  preview.hidden = true;
  const remove = document.createElement('button');
  remove.id = 'commentPhotoRemove';
  remove.type = 'button';
  remove.textContent = '移除照片';
  remove.hidden = true;
  details.append(preview,remove);
  wrap.append(pick,input,details);
  form.insertBefore(wrap,form.querySelector('.actions'));
  pick.addEventListener('click',()=>{if(!busy)input.click();});
  const submit = form.querySelector('button[type="submit"]');

  function clearPhoto() {
    photo = null;
    input.value = '';
    preview.removeAttribute('src');
    preview.hidden = true;
    remove.hidden = true;
    details.hidden = true;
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
        details.hidden = false;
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
