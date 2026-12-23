'use strict';
// NICE BOX 管理後台留言照片預覽與單獨刪圖。
(() => {
  const root = document.getElementById('adminComments');
  if (!root) return;
  const byPost = new Map();
  const processed = new WeakSet();
  async function listFor(postId) {
    if (!byPost.has(postId)) {
      byPost.set(postId,fetch(`/api/admin/comment-photo-index/${postId}`,{cache:'no-store'})
        .then(r=>{if(!r.ok)throw Error('管理員照片列表無法讀取');return r.json();})
        .then(data=>new Set(data.ids))
        .catch(e=>{byPost.delete(postId);throw e;}));
    }
    return byPost.get(postId);
  }
  async function enhance(card) {
    if (processed.has(card)) return;
    processed.add(card);
    const group = card.closest('details.admin-group');
    const groupText = group?.querySelector('summary .fine')?.textContent || '';
    const line = card.querySelector('.fine')?.textContent || '';
    const postId = Number(groupText.match(/#(\d+)/)?.[1]);
    const commentId = Number(line.match(/#(\d+)/)?.[1]);
    if (!Number.isSafeInteger(postId) || !Number.isSafeInteger(commentId)) return;
    try {
      const ids=await listFor(postId);
      if (!card.isConnected || !ids.has(commentId)) return;
      const box=document.createElement('div');
      box.style.cssText='display:flex;flex-direction:column;gap:8px;align-items:flex-start;margin:8px 0';
      const img=document.createElement('img');
      img.src=`/api/admin/comment-photos/${commentId}`;
      img.alt='留言附加照片（管理員檢視）';
      img.loading='lazy';
      img.style.cssText='max-width:min(100%,260px);max-height:260px;object-fit:contain;border-radius:7px';
      const remove=document.createElement('button');
      remove.type='button';
      remove.textContent='只移除留言照片';
      remove.className='danger-btn';
      remove.addEventListener('click',async () => {
        if (!confirm(`確定永久移除留言 #${commentId} 的照片？留言文字將保留。`))return;
        remove.disabled=true;
        try {
          const response=await fetch(`/api/admin/comment-photos/${commentId}`,{method:'DELETE'});
          const json=await response.json();
          if (!response.ok||!json.ok)throw Error(json.error||'無法刪除照片。');
          box.remove();
          byPost.delete(postId);
        } catch(e) {alert(e.message);} finally {remove.disabled=false;}
      });
      box.append(img,remove);
      card.append(box);
    } catch(e) {console.warn(e);}
  }
  const observer=new MutationObserver(() => root.querySelectorAll('.admin-comment').forEach(enhance));
  observer.observe(root,{subtree:true,childList:true});
})();
