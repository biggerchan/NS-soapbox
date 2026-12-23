'use strict';
// NICE BOX 留言照片擴充：不取代原有文章、留言 API。
module.exports = function mountCommentPhotos({app, db, sharp, writeLimiter}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS comment_photos (
      comment_id INTEGER PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
      data BLOB NOT NULL
    );
  `);
  const fail = (res, status, error) => res.status(status).json({error});
  const validId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;

  app.post('/api/posts/:id/photo-comments', writeLimiter, async (req, res, next) => {
    const postId = Number(req.params.id);
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const image = req.body?.image;
    if (!validId(postId) || body.length < 2 || body.length > 500) {
      return fail(res, 400, '留言文字需要 2–500 字。');
    }
    if (!db.prepare('SELECT id FROM posts WHERE id=? AND hidden=0').get(postId)) {
      return fail(res, 404, '文章不存在。');
    }
    if (typeof image !== 'string' || image.length > 2800000 ||
        !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) {
      return fail(res, 400, '請上傳一張有效的 JPG、PNG 或 WebP 照片。');
    }
    let data;
    try {
      const raw = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64');
      if (raw.length > 2100000) throw Error('too large');
      const source = sharp(raw, {limitInputPixels:20000000, failOn:'error'});
      const meta = await source.metadata();
      if (!['jpeg','png','webp'].includes(meta.format) || (meta.pages||1) !== 1) throw Error('invalid');
      // 重新編碼為 WebP，清除 EXIF 和原有拍攝位置等中繼資料。
      data = await source.rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer();
      if (data.length > 1500000) throw Error('too large');
    } catch (_) {
      return fail(res, 400, '照片無法處理。請選擇較小的 JPG、PNG 或 WebP。');
    }
    try {
      const id = db.transaction(() => {
        // 寫入前再次檢查文章，並和照片一起在同一交易內保存。
        if (!db.prepare('SELECT id FROM posts WHERE id=? AND hidden=0').get(postId)) return null;
        const inserted = db.prepare('INSERT INTO comments(post_id,body) VALUES(?,?)').run(postId,body);
        db.prepare('INSERT INTO comment_photos(comment_id,data) VALUES(?,?)').run(inserted.lastInsertRowid,data);
        return inserted.lastInsertRowid;
      })();
      if (id === null) return fail(res,404,'文章不存在。');
      return res.status(201).json({id});
    } catch (e) { next(e); }
  });

  app.get('/api/posts/:id/comment-photo-index', (req,res) => {
    const postId = Number(req.params.id);
    if (!validId(postId)) return fail(res,400,'無效文章。');
    if (!db.prepare('SELECT id FROM posts WHERE id=? AND hidden=0').get(postId)) return fail(res,404,'文章不存在。');
    const rows = db.prepare(`SELECT c.id,
      EXISTS(SELECT 1 FROM comment_photos cp WHERE cp.comment_id=c.id) AS has_photo
      FROM comments c WHERE c.post_id=? AND c.hidden=0
      ORDER BY c.created_at ASC LIMIT 300`).all(postId);
    res.set('Cache-Control','no-store').json({comments:rows});
  });

  app.get('/api/comment-photos/:id', (req,res) => {
    if (!validId(req.params.id)) return fail(res,404,'照片不存在。');
    const row = db.prepare(`SELECT cp.data FROM comment_photos cp
      JOIN comments c ON c.id=cp.comment_id
      JOIN posts p ON p.id=c.post_id
      WHERE cp.comment_id=? AND c.hidden=0 AND p.hidden=0`).get(Number(req.params.id));
    if (!row) return fail(res,404,'照片不存在。');
    res.set('Cache-Control','no-store').type('webp').send(row.data);
  });

  // 以下三個路由必須在 server.js 原有 adminAuth 中介軟體之後註冊。
  app.get('/api/admin/comment-photo-index/:postId', (req,res) => {
    const id = Number(req.params.postId);
    if (!validId(id)) return fail(res,400,'無效文章。');
    const rows = db.prepare(`SELECT c.id FROM comments c
      JOIN comment_photos cp ON cp.comment_id=c.id
      WHERE c.post_id=? ORDER BY c.id`).all(id);
    res.set('Cache-Control','no-store').json({ids:rows.map(r=>r.id)});
  });
  app.get('/api/admin/comment-photos/:id', (req,res) => {
    if (!validId(req.params.id)) return fail(res,404,'照片不存在。');
    const row = db.prepare('SELECT data FROM comment_photos WHERE comment_id=?').get(Number(req.params.id));
    if (!row) return fail(res,404,'照片不存在。');
    res.set('Cache-Control','no-store').type('webp').send(row.data);
  });
  app.delete('/api/admin/comment-photos/:id', (req,res) => {
    if (!validId(req.params.id)) return fail(res,400,'無效照片。');
    const result = db.prepare('DELETE FROM comment_photos WHERE comment_id=?').run(Number(req.params.id));
    res.json({ok:result.changes>0});
  });
};
