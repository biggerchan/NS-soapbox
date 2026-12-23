'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const sharp = require('sharp');

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = path.resolve(process.env.DB_PATH || './data/soapbox.sqlite');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
if (process.env.NODE_ENV === 'production' && ADMIN_PASSWORD.length < 16) {
  throw new Error('Set ADMIN_PASSWORD to at least 16 characters before production deployment');
}
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 category TEXT NOT NULL,
 title TEXT NOT NULL,
 body TEXT NOT NULL,
 likes INTEGER NOT NULL DEFAULT 0,
 hidden INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS comments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
 body TEXT NOT NULL,
 hidden INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS reports (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 target_type TEXT NOT NULL CHECK (target_type IN ('post','comment')),
 target_id INTEGER NOT NULL,
 reason TEXT NOT NULL,
 resolved INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_posts_visible_date ON posts(hidden, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, hidden, created_at);
`);

// 可編輯文案：首次啟動建立預設值，不覆蓋已保存的修改。
const DEFAULT_SITE_TEXT = Object.freeze({
  brand: '公司肥皂箱',
  badge: '公開匿名討論區',
  eyebrow: 'SPEAK FREELY · LISTEN OPENLY',
  hero_line1: '有些話，',
  hero_line2: '值得被聽見。',
  hero_description: '分享觀點、提出建議、一起改善工作環境。無須註冊，公開閱讀，匿名發聲。',
  card_title: '一個讓想法被看見的地方',
  card_description: '尊重彼此，討論事情，而不是攻擊個人。',
  board_title: '大家在討論',
  board_description: '每一則聲音，都有被理解的機會。',
  footer: '公司肥皂箱 · 公開匿名意見平台'
});
db.exec(`CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
const insertSetting = db.prepare('INSERT OR IGNORE INTO site_settings(key,value) VALUES(?,?)');
for (const [key,value] of Object.entries(DEFAULT_SITE_TEXT)) insertSetting.run(key,value);
function siteText(){
  const rows=db.prepare('SELECT key,value FROM site_settings').all();
  return Object.fromEntries(rows.filter(row=>Object.hasOwn(DEFAULT_SITE_TEXT,row.key)).map(row=>[row.key,row.value]));
}

db.exec(`
CREATE TABLE IF NOT EXISTS announcements (id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS reactions (post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE, visitor TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY(post_id,visitor));
CREATE TABLE IF NOT EXISTS post_images (id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE, data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS idx_images_post ON post_images(post_id);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS post_owners (post_id INTEGER PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE, secret_hash TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, edited_at TEXT, withdrawn_at TEXT);
CREATE TABLE IF NOT EXISTS photo_id_counter (id INTEGER PRIMARY KEY CHECK(id=1), last_id INTEGER NOT NULL);
INSERT OR IGNORE INTO photo_id_counter(id,last_id) SELECT 1,COALESCE(MAX(id),0) FROM post_images;
CREATE TABLE IF NOT EXISTS post_revisions (id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE, category TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, image_ids TEXT NOT NULL, changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
`);
function insertPhoto(postId,data){const id=db.prepare('UPDATE photo_id_counter SET last_id=MAX(last_id,(SELECT COALESCE(MAX(id),0) FROM post_images))+1 WHERE id=1 RETURNING last_id').get().last_id;db.prepare('INSERT INTO post_images(id,post_id,data) VALUES(?,?,?)').run(id,postId,data);}
function ownerHash(req){const key=req.get('x-post-owner')||'';return /^[a-f0-9]{64}$/.test(key)?crypto.createHash('sha256').update(key).digest('hex'):null;}
function ownership(id){return db.prepare('SELECT secret_hash,version,edited_at,withdrawn_at FROM post_owners WHERE post_id=?').get(id);}
function owns(req,record){const hash=ownerHash(req);return !!(hash&&record&&!record.withdrawn_at&&crypto.timingSafeEqual(Buffer.from(hash,'hex'),Buffer.from(record.secret_hash,'hex')));}
const emojis=['👍','😂','😡'];
function visitor(req){const v=req.get('x-visitor-id')||'';return /^[a-f0-9-]{36}$/i.test(v)?crypto.createHash('sha256').update(v).digest('hex'):null;}
function decorate(post,req){
 const counts=Object.fromEntries(emojis.map(e=>[e,0]));counts['👍']=post.likes;
 for(const r of db.prepare('SELECT emoji,COUNT(*) AS n FROM reactions WHERE post_id=? GROUP BY emoji').all(post.id)) if(emojis.includes(r.emoji)) counts[r.emoji]+=r.n;
 const owner=ownership(post.id);
 return {...post,canEdit:owns(req,owner),edited_at:owner?.edited_at||null,editVersion:owns(req,owner)?owner.version:null,reactions:counts,myReaction:db.prepare(`SELECT emoji FROM reactions WHERE post_id=? AND visitor=? AND emoji IN ('👍','😂','😡')`).get(post.id,visitor(req))?.emoji||null,images:db.prepare('SELECT id FROM post_images WHERE post_id=? ORDER BY id').all(post.id).map(r=>r.id)};
}
const app = express();
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({contentSecurityPolicy: {
  directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"], upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null }
}}));
app.use('/api', rateLimit({windowMs: 15*60*1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false, message: {error:'操作太頻繁，請稍後再試。'}}));
const writeLimiter = rateLimit({windowMs: 15*60*1000, limit: 15, standardHeaders:'draft-7', legacyHeaders:false, message: {error:'發文或互動過於頻繁，請 15 分鐘後再試。'}});
app.use((req,res,next)=>express.json({limit:((req.method==='POST'&&(req.path==='/api/posts'||/^\/api\/posts\/\d+\/photo-comments$/.test(req.path)))||(req.method==='PUT'&&/^\/api\/posts\/\d+$/.test(req.path)))?'12mb':'16kb'})(req,res,next));
const categories = ['公司制度','工作環境','福利建議','心情分享','其他'];
const clean = (v, max) => typeof v === 'string' ? v.trim().slice(0,max+1) : '';
const isValid = (s, min, max) => s.length >= min && s.length <= max;
const fail = (res, code, msg) => res.status(code).json({error: msg});

app.get('/api/site-settings', (req,res) => res.json({settings:siteText()}));
app.get('/api/posts', (req,res) => {
 res.set('Cache-Control','no-store');
 const category = clean(req.query.category, 20);
 const sort = req.query.sort === 'popular' ? 'popular' : 'new';
 const limit = 30;
 const page = Math.min(100, Math.max(1, Number.parseInt(req.query.page,10)||1));
 const where = category && categories.includes(category) ? 'WHERE hidden=0 AND category=?' : 'WHERE hidden=0';
 const args = category && categories.includes(category) ? [category] : [];
 const order = sort === 'popular' ? `(likes + (SELECT COUNT(*) FROM reactions WHERE post_id=posts.id AND emoji IN ('👍','😂','😡'))) DESC, created_at DESC` : 'created_at DESC';
 const rows = db.prepare(`SELECT id, category, title, body, likes, created_at,
 (SELECT COUNT(*) FROM comments WHERE post_id=posts.id AND hidden=0) AS comments_count
 FROM posts ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args,limit,(page-1)*limit);
 const total = db.prepare(`SELECT COUNT(*) AS count FROM posts ${where}`).get(...args).count;
 res.json({posts:rows.map(p=>decorate(p,req)), total, page, pages:Math.max(1,Math.ceil(total/limit))});
});
async function encodeImages(inputs){
 if(!Array.isArray(inputs)||inputs.length>4)throw Error('images');
 const images=[];
 for(const value of inputs){
  if(typeof value!=='string'||value.length>2800000||!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value))throw Error('format');
  const raw=Buffer.from(value.split(',')[1],'base64');
  const image=sharp(raw,{limitInputPixels:20000000,failOn:'error'});const meta=await image.metadata();
  if(!['jpeg','png','webp'].includes(meta.format)||(meta.pages||1)>1)throw Error('format');
  const data=await image.rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer();
  if(data.length>1500000)throw Error('size');images.push(data);
 }
 return images;
}
function postFields(req){const category=clean(req.body?.category,20),title=clean(req.body?.title,100),body=clean(req.body?.body,1500);return categories.includes(category)&&isValid(title,4,100)&&isValid(body,10,1500)?{category,title,body}:null;}
app.post('/api/posts', writeLimiter, async (req,res,next) => {
 const fields=postFields(req);if(!fields)return fail(res,400,'請填寫分類、4–100 字標題及 10–1500 字內容。');
 const hash=ownerHash(req);if(!hash)return fail(res,400,'請重新整理頁面後再發布。');
 let images;try{images=await encodeImages(req.body?.images??[]);}catch{return fail(res,400,'照片格式、數量或大小不符合限制。');}
 try{const id=db.transaction(()=>{const result=db.prepare('INSERT INTO posts(category,title,body) VALUES(?,?,?)').run(fields.category,fields.title,fields.body);const id=result.lastInsertRowid;db.prepare('INSERT INTO post_owners(post_id,secret_hash) VALUES(?,?)').run(id,hash);for(const data of images)insertPhoto(id,data);return id;})();res.status(201).json({id});}catch(e){next(e);}
});
function visibleOwned(req,id){const post=db.prepare('SELECT id,category,title,body FROM posts WHERE id=? AND hidden=0').get(id);const owner=ownership(id);return post&&owns(req,owner)?{post,owner}:null;}
app.put('/api/posts/:id',writeLimiter,async(req,res,next)=>{
 const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return fail(res,400,'無效文章。');
 if(!visibleOwned(req,id))return fail(res,403,'沒有此文章的編輯權限。');
 const fields=postFields(req),keep=req.body?.keepImages,inputs=req.body?.images??[],version=req.body?.version;
 if(!fields||!Array.isArray(keep)||!Array.isArray(inputs)||keep.length+inputs.length>4||new Set(keep).size!==keep.length||keep.some(x=>!Number.isSafeInteger(x)||x<1)||!Number.isSafeInteger(version))return fail(res,400,'文章或照片資料不正確。');
 let images;try{images=await encodeImages(inputs);}catch{return fail(res,400,'照片格式或大小不符合限制。');}
 try{const result=db.transaction(()=>{
  const current=visibleOwned(req,id);if(!current)return 403;if(current.owner.version!==version)return 409;
  const ids=db.prepare('SELECT id FROM post_images WHERE post_id=? ORDER BY id').all(id).map(r=>r.id);if(keep.some(x=>!ids.includes(x)))return 409;
  db.prepare('INSERT INTO post_revisions(post_id,category,title,body,image_ids) VALUES(?,?,?,?,?)').run(id,current.post.category,current.post.title,current.post.body,JSON.stringify(ids));
  db.prepare('UPDATE posts SET category=?,title=?,body=? WHERE id=?').run(fields.category,fields.title,fields.body,id);
  for(const imageId of ids)if(!keep.includes(imageId))db.prepare('DELETE FROM post_images WHERE post_id=? AND id=?').run(id,imageId);
  for(const data of images)insertPhoto(id,data);
  db.prepare("UPDATE post_owners SET version=version+1,edited_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE post_id=?").run(id);return 200;
 })();if(result!==200)return fail(res,result,result===403?'沒有此文章的編輯權限。':'文章已更新，請重新整理再編輯。');res.json({ok:true});}catch(e){next(e);}
});
app.delete('/api/posts/:id',writeLimiter,(req,res,next)=>{
 const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return fail(res,400,'無效文章。');
 try{const ok=db.transaction(()=>{if(!visibleOwned(req,id))return false;db.prepare('UPDATE posts SET hidden=1 WHERE id=?').run(id);db.prepare("UPDATE post_owners SET withdrawn_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE post_id=?").run(id);return true;})();if(!ok)return fail(res,403,'沒有此文章的刪除權限。');res.json({ok:true});}catch(e){next(e);}
});
app.get('/api/posts/:id/comments', (req,res) => {
 const id=Number(req.params.id); if (!Number.isSafeInteger(id)||id<1) return fail(res,400,'無效文章。');
 const post=db.prepare('SELECT id FROM posts WHERE id=? AND hidden=0').get(id);
 if (!post) return fail(res,404,'文章不存在。');
 res.json({comments:db.prepare('SELECT id,body,created_at FROM comments WHERE post_id=? AND hidden=0 ORDER BY created_at ASC LIMIT 300').all(id)});
});
app.post('/api/posts/:id/comments', writeLimiter, (req,res) => {
 const id=Number(req.params.id), body=clean(req.body?.body,500);
 if (!Number.isSafeInteger(id)||id<1 || !isValid(body,2,500)) return fail(res,400,'留言需要 2–500 字。');
 if (!db.prepare('SELECT id FROM posts WHERE id=? AND hidden=0').get(id)) return fail(res,404,'文章不存在。');
 const result=db.prepare('INSERT INTO comments(post_id,body) VALUES(?,?)').run(id,body);
 res.status(201).json({id:result.lastInsertRowid});
});
app.get('/api/announcements',(req,res)=>res.json({announcements:db.prepare('SELECT * FROM announcements ORDER BY pinned DESC,created_at DESC,id DESC LIMIT 100').all()}));
app.get('/api/images/:id',(req,res)=>{const r=db.prepare('SELECT i.data FROM post_images i JOIN posts p ON p.id=i.post_id WHERE i.id=? AND p.hidden=0').get(Number(req.params.id));if(!r)return fail(res,404,'圖片不存在。');res.set('Cache-Control','no-store').type('webp').send(r.data);});
app.post('/api/posts/:id/reaction',writeLimiter,(req,res)=>{
 const id=Number(req.params.id),v=visitor(req),emoji=req.body?.emoji;
 if(!v||!(emoji===null||emojis.includes(emoji)))return fail(res,400,'無效表情。');
 const post=db.prepare('SELECT * FROM posts WHERE id=? AND hidden=0').get(id);if(!post)return fail(res,404,'文章不存在。');
 if(emoji===null)db.prepare('DELETE FROM reactions WHERE post_id=? AND visitor=?').run(id,v);
 else db.prepare('INSERT INTO reactions(post_id,visitor,emoji) VALUES(?,?,?) ON CONFLICT(post_id,visitor) DO UPDATE SET emoji=excluded.emoji').run(id,v,emoji);
 res.json(decorate(post,req));
});
app.post('/api/posts/:id/like',writeLimiter,(req,res)=>fail(res,410,'請重新整理頁面，使用新版表情互動。'));
app.post('/api/reports',writeLimiter,(req,res)=>{
 const type=clean(req.body?.type,20), id=Number(req.body?.id), reason=clean(req.body?.reason,200);
 if (!['post','comment'].includes(type)||!Number.isSafeInteger(id)||id<1||!isValid(reason,4,200)) return fail(res,400,'請選擇有效項目並輸入 4–200 字檢舉理由。');
 const table=type==='post'?'posts':'comments';
 if (!db.prepare(`SELECT id FROM ${table} WHERE id=? AND hidden=0`).get(id)) return fail(res,404,'項目不存在。');
 db.prepare('INSERT INTO reports(target_type,target_id,reason) VALUES(?,?,?)').run(type,id,reason);
 res.status(201).json({ok:true});
});

function adminAuth(req,res,next){
 if (!ADMIN_PASSWORD) return fail(res,503,'尚未設定管理員密碼。');
 const value=req.headers.authorization||'';
 const raw=value.startsWith('Basic ')?Buffer.from(value.slice(6),'base64').toString('utf8'):'';
 const split=raw.indexOf(':'); const name=split>=0?raw.slice(0,split):''; const pass=split>=0?raw.slice(split+1):'';
 const expected=Buffer.from(ADMIN_PASSWORD); const actual=Buffer.from(pass);
 const equal=actual.length===expected.length && crypto.timingSafeEqual(actual,expected);
 if (name!=='admin'||!equal) {res.setHeader('WWW-Authenticate','Basic realm="Soapbox Admin"');return fail(res,401,'需要管理員認證。');}
 next();
}
// 防止其他網站透過已儲存的 Basic 認證執行管理動作。
app.use('/api/admin', (req,res,next) => {
 if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
   const origin=req.get('origin');
   if (!origin) return fail(res,403,'缺少來源資訊，請從本站管理後台操作。');
   try {
     const originUrl=new URL(origin);
     const host=req.get('x-forwarded-host') || req.get('host');
     const forwardedProto=req.get('x-forwarded-proto') || req.protocol;
     if (originUrl.origin!==`${forwardedProto}://${host}`) return fail(res,403,'不允許跨網站管理操作。');
   } catch { return fail(res,403,'來源資訊不正確。'); }
 }
 next();
});
app.use('/api/admin',adminAuth);
app.get('/api/admin/announcements',(req,res)=>res.json({announcements:db.prepare('SELECT * FROM announcements ORDER BY pinned DESC,id DESC').all()}));
function saveAnnouncement(req,res){const title=clean(req.body?.title,100),body=clean(req.body?.body,1500),pinned=req.body?.pinned===true?1:0;if(!isValid(title,1,100)||!isValid(body,1,1500))return fail(res,400,'請填寫公告標題與內容。');if(req.params.id){if(!db.prepare('UPDATE announcements SET title=?,body=?,pinned=? WHERE id=?').run(title,body,pinned,Number(req.params.id)).changes)return fail(res,404,'公告不存在。');}else db.prepare('INSERT INTO announcements(title,body,pinned) VALUES(?,?,?)').run(title,body,pinned);res.json({ok:true});}
app.post('/api/admin/announcements',saveAnnouncement);
app.put('/api/admin/announcements/:id',saveAnnouncement);
app.delete('/api/admin/announcements/:id',(req,res)=>res.json({ok:!!db.prepare('DELETE FROM announcements WHERE id=?').run(Number(req.params.id)).changes}));
app.get('/api/admin/posts/:id/revisions',(req,res)=>{res.set('Cache-Control','no-store');res.json({revisions:db.prepare('SELECT category,title,body,image_ids,changed_at FROM post_revisions WHERE post_id=? ORDER BY id DESC').all(Number(req.params.id)),withdrawn_at:ownership(Number(req.params.id))?.withdrawn_at||null});});
app.get('/api/admin/posts/:id/images',(req,res)=>res.json({images:db.prepare('SELECT id FROM post_images WHERE post_id=?').all(Number(req.params.id)).map(r=>r.id)}));
app.get('/api/admin/images/:id',(req,res)=>{const r=db.prepare('SELECT data FROM post_images WHERE id=?').get(Number(req.params.id));if(!r)return fail(res,404,'圖片不存在。');res.set('Cache-Control','no-store').type('webp').send(r.data);});
app.delete('/api/admin/images/:id',(req,res)=>res.json({ok:!!db.prepare('DELETE FROM post_images WHERE id=?').run(Number(req.params.id)).changes}));

app.get('/api/admin/reports',(req,res)=>{
 res.json({reports:db.prepare(`SELECT r.*, CASE WHEN r.target_type='post' THEN (SELECT title FROM posts WHERE id=r.target_id) ELSE (SELECT body FROM comments WHERE id=r.target_id) END AS target_excerpt FROM reports r WHERE r.resolved=0 ORDER BY r.created_at DESC LIMIT 200`).all()});
});
app.post('/api/admin/hide',(req,res)=>{
 const type=clean(req.body?.type,20),id=Number(req.body?.id);
 if (!['post','comment'].includes(type)||!Number.isSafeInteger(id)||id<1) return fail(res,400,'無效項目。');
 const table=type==='post'?'posts':'comments';
 const result=db.prepare(`UPDATE ${table} SET hidden=1 WHERE id=?`).run(id);
 db.prepare('UPDATE reports SET resolved=1 WHERE target_type=? AND target_id=?').run(type,id);
 res.json({ok:result.changes>0});
});
app.post('/api/admin/resolve',(req,res)=>{
 const id=Number(req.body?.id);if(!Number.isSafeInteger(id)||id<1)return fail(res,400,'無效檢舉。');
 res.json({ok:db.prepare('UPDATE reports SET resolved=1 WHERE id=?').run(id).changes>0});
});
// 管理員可查看全部文章/留言（包括已隱藏），不修改原有資料結構。
app.get('/api/admin/posts',(req,res)=>{
 const page=Math.min(1000,Math.max(1,Number.parseInt(req.query.page,10)||1)),limit=20;
 const q=String(req.query.q||'').slice(0,200), id=Number(req.query.post_id||0);
 const where=`WHERE (?=0 OR p.id=?) AND (?='' OR instr(p.title,?)>0 OR instr(p.body,?)>0 OR instr(p.category,?)>0)`;
 const args=[id,id,q,q,q,q];
 const order=req.query.sort==='old'?'p.id ASC':req.query.sort==='comments'?'comments_count DESC,p.id DESC':'p.id DESC';
 const total=db.prepare(`SELECT COUNT(*) AS count FROM posts p ${where}`).get(...args).count;
 const posts=db.prepare(`SELECT p.id,p.category,p.title,p.body,p.likes,p.hidden,p.created_at,o.edited_at,o.withdrawn_at,
 (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comments_count,
 (SELECT COUNT(*) FROM post_images i WHERE i.post_id=p.id) AS photos_count
 FROM posts p LEFT JOIN post_owners o ON o.post_id=p.id ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args,limit,(page-1)*limit);
 res.json({posts,total,page,pages:Math.max(1,Math.ceil(total/limit))});
});
app.get('/api/admin/comment-groups',(req,res)=>{
 const page=Math.min(1000,Math.max(1,Number.parseInt(req.query.page,10)||1)),limit=20;
 const q=String(req.query.q||'').slice(0,200),id=Number(req.query.post_id||0);
 const where=`WHERE (?=0 OR p.id=?) AND EXISTS(SELECT 1 FROM comments c WHERE c.post_id=p.id) AND (?='' OR instr(p.title,?)>0 OR EXISTS(SELECT 1 FROM comments c WHERE c.post_id=p.id AND instr(c.body,?)>0))`;
 const args=[id,id,q,q,q];
 const order=req.query.sort==='old'?'first_id ASC':req.query.sort==='comments'?'comments_count DESC,last_id DESC':'last_id DESC';
 const total=db.prepare(`SELECT COUNT(*) AS count FROM posts p ${where}`).get(...args).count;
 const groups=db.prepare(`SELECT p.id,p.title,p.category,(SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comments_count,(SELECT MAX(id) FROM comments c WHERE c.post_id=p.id) AS last_id,(SELECT MIN(id) FROM comments c WHERE c.post_id=p.id) AS first_id FROM posts p ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args,limit,(page-1)*limit);
 res.json({groups,total,page,pages:Math.max(1,Math.ceil(total/limit))});
});
app.get('/api/admin/comments',(req,res)=>{
 const page=Math.min(1000,Math.max(1,Number.parseInt(req.query.page,10)||1));
 const limit=30;
 const postId=req.query.post_id ? Number(req.query.post_id) : null;
 if(postId!==null && (!Number.isSafeInteger(postId)||postId<1)) return fail(res,400,'文章編號不正確。');
 const filter=postId!==null?'WHERE c.post_id=?':'';
 const args=postId!==null?[postId]:[];
 const total=db.prepare(`SELECT COUNT(*) AS count FROM comments c ${filter}`).get(...args).count;
 const comments=db.prepare(`SELECT c.id,c.post_id,c.body,c.hidden,c.created_at,p.title AS post_title
 FROM comments c JOIN posts p ON p.id=c.post_id ${filter} ORDER BY c.id DESC LIMIT ? OFFSET ?`).all(...args,limit,(page-1)*limit);
 res.json({comments,total,page,pages:Math.max(1,Math.ceil(total/limit))});
});
app.get('/api/admin/site-settings',(req,res)=>res.json({settings:siteText(),keys:Object.keys(DEFAULT_SITE_TEXT)}));
app.put('/api/admin/site-settings',(req,res)=>{
 const input=req.body?.settings;
 if(!input||typeof input!=='object'||Array.isArray(input)) return fail(res,400,'缺少文案設定。');
 const entries=Object.entries(input);
 if(entries.length===0 || entries.some(([k,v])=>!Object.hasOwn(DEFAULT_SITE_TEXT,k)||typeof v!=='string'||v.trim().length<1||v.trim().length>350)) return fail(res,400,'文案欄位或字數不正確（每欄 1–350 字）。');
 const update=db.prepare('UPDATE site_settings SET value=? WHERE key=?');
 db.transaction(()=>{for(const [k,v] of entries) update.run(v.trim(),k);})();
 res.json({ok:true,settings:siteText()});
});
app.patch('/api/admin/content/:type/:id',(req,res)=>{
 const type=req.params.type, id=Number(req.params.id), hidden=req.body?.hidden;
 if(!['post','comment'].includes(type)||!Number.isSafeInteger(id)||id<1||typeof hidden!=='boolean') return fail(res,400,'管理操作資料不正確。');
 const table=type==='post'?'posts':'comments';
 const result=db.prepare(`UPDATE ${table} SET hidden=? WHERE id=?`).run(hidden?1:0,id);
 if(!result.changes)return fail(res,404,'找不到內容。');
 if(hidden)db.prepare('UPDATE reports SET resolved=1 WHERE target_type=? AND target_id=?').run(type,id);
 res.json({ok:true});
});
const deleteContent=db.transaction((type,id)=>{
 if(type==='post'){
   db.prepare("DELETE FROM reports WHERE target_type='post' AND target_id=?").run(id);
   db.prepare("DELETE FROM reports WHERE target_type='comment' AND target_id IN (SELECT id FROM comments WHERE post_id=?)").run(id);
   return db.prepare('DELETE FROM posts WHERE id=?').run(id).changes;
 }
 db.prepare("DELETE FROM reports WHERE target_type='comment' AND target_id=?").run(id);
 return db.prepare('DELETE FROM comments WHERE id=?').run(id).changes;
});
app.delete('/api/admin/content/:type/:id',(req,res)=>{
 const type=req.params.type,id=Number(req.params.id);
 if(!['post','comment'].includes(type)||!Number.isSafeInteger(id)||id<1)return fail(res,400,'管理操作資料不正確。');
 const changes=deleteContent(type,id);
 if(!changes)return fail(res,404,'找不到內容。');
 res.json({ok:true});
});

require('./comment-photo-feature')({app,db,sharp,writeLimiter});
app.use(express.static(path.join(__dirname,'public'),{index:'index.html',maxAge:0}));
app.use((err,req,res,next)=>{if(err.type==='entity.too.large')return fail(res,413,'上傳資料太大。');if(err instanceof SyntaxError&&'body'in err)return fail(res,400,'JSON 格式錯誤。');console.error(err);fail(res,500,'伺服器發生錯誤。');});
app.listen(PORT,()=>console.log(`Soapbox running at http://localhost:${PORT}`));
