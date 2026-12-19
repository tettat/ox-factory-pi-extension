'use strict';
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {uuid,keys,fail,DeskError}=require('./errors.cjs');
const {photoURL,webp,sourceOK}=require('./project-home-image.cjs');

// A data file belonging to the selected factory, not an Electron preference,
// model attachment, or a reference to the operator's original photo. Never
// touch the project/history journals. Reading an undecorated factory writes nothing.
const FILE='project-home-photos.v1.sqlite',APP=0x4f585048;
const canonical=s=>process.platform==='win32'?path.resolve(s).toLowerCase():path.resolve(s);
const empty=s=>({id:s.id,sourceId:s.sourceId,revision:0,coverId:null,photos:[]});
function ensureFile(file){
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!st)return null;
  if(!st.isFile()||st.isSymbolicLink()||st.nlink>1||canonical(fs.realpathSync(file))!==canonical(file))fail('projectHomeUnavailable');
  return st;
}
function use(scope,mode,fn){
  scope.current();let db,tx=false;
  try{
    if(canonical(fs.realpathSync(scope.root))!==canonical(scope.root))fail('projectHomeUnavailable');
    const file=path.join(scope.root,FILE);
    const st=ensureFile(file);
    if(!st&&mode!=='create')return fn(null);
    for(const suffix of ['-wal','-shm','-journal'])ensureFile(file+suffix);
    if(!st){
      try{fs.closeSync(fs.openSync(file,'wx',0o600));}catch(e){if(e.code!=='EEXIST')throw e;ensureFile(file);}
    }
    db=new DatabaseSync(file,{readOnly:mode==='read',allowExtension:false});
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=400; PRAGMA foreign_keys=ON;');
    // Never accept an unrelated SQLite file at this reserved name.
    const appId=()=>db.prepare('PRAGMA application_id').get().application_id;
    if(appId()!==APP){
      if(mode!=='create'||appId()!==0||db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())fail('projectHomeUnavailable');
      db.exec('PRAGMA auto_vacuum=FULL');
    }
    db.exec(mode==='read'?'BEGIN':'BEGIN IMMEDIATE');tx=true;
    if(appId()!==APP){
      if(mode!=='create'||appId()!==0||db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())fail('projectHomeUnavailable');
      db.exec(`CREATE TABLE boards(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, cover TEXT);
        CREATE TABLE photos(id TEXT PRIMARY KEY, board TEXT NOT NULL REFERENCES boards(id), name TEXT NOT NULL,
          w INTEGER NOT NULL,h INTEGER NOT NULL,x REAL NOT NULL,y REAL NOT NULL, image BLOB NOT NULL, thumb BLOB);
        CREATE INDEX by_project ON photos(board); PRAGMA application_id=${APP}; PRAGMA user_version=1;`);
    }
    if(db.prepare('PRAGMA user_version').get().user_version!==1)fail('projectHomeUnavailable');
    // All queries/updates in fn are synchronous and share this one snapshot.
    scope.current();const out=fn(db);db.exec('COMMIT');tx=false;return out;
  }catch(e){
    if(tx)try{db.exec('ROLLBACK');}catch{}
    if(e instanceof DeskError)throw e;fail('projectHomeUnavailable');
  }finally{db?.close();}
}
function view(db,s){
  const out=empty(s);if(!db)return out;
  const row=db.prepare('SELECT revision,cover FROM boards WHERE id=?').get(s.id);
  if(!row)return out;
  out.revision=row.revision;out.coverId=row.cover;
  out.photos=db.prepare('SELECT id,name,w AS width,h AS height,x,y,(thumb IS NOT NULL) AS small FROM photos WHERE board=? ORDER BY rowid').all(s.id)
    .map(({small,...p})=>{const url=photoURL(s,p.id);return {...p,url,thumbUrl:small?url+'/thumb':url};});
  return out;
}
function inputScope(i){
  if(!sourceOK(i.sourceId)||!Number.isSafeInteger(i.revision)||i.revision<0)fail('invalid');
}
function verify(db,s,i){
  if(i.sourceId!==s.sourceId)fail('factorySourceChanged');
  const revision=db?.prepare('SELECT revision FROM boards WHERE id=?').get(s.id)?.revision??0;
  if(revision!==i.revision)fail('projectHomeConflict');
}
const unit=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1;
const defaultSpots=[[.14,.22],[.80,.65],[.71,.09],[.22,.78],[.46,.45],[.95,.30],[.52,.86],[.02,.50]];
function spot(rows){
  if(!rows.length)return defaultSpots[0];
  const candidates=[...defaultSpots,...Array.from({length:35},(_,i)=>[(i%7)/6,Math.floor(i/7)/4])];
  let best=candidates[0],distance=-1;
  for(const pt of candidates){
    const d=Math.min(...rows.map(r=>(r.x-pt[0])**2+(r.y-pt[1])**2));
    if(d>distance){distance=d;best=pt;}
  }
  return best;
}
const edited=(db,s)=>{db.prepare('UPDATE boards SET revision=revision+1 WHERE id=?').run(s.id);return view(db,s);};
class ProjectHomes{
  constructor(directory){this.directory=directory;}
  read(s){return use(s,'read',db=>view(db,s));}
  async add(i){
    keys(i,['id','sourceId','revision','name','data','thumbData']);inputScope(i);
    if(typeof i.name!=='string'||i.name.length>1024)fail('invalid');
    const s=await this.directory.context(i.id);if(s.sourceId!==i.sourceId)fail('factorySourceChanged');
    const name=path.win32.basename(i.name).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,'').trim().slice(0,120)||'照片';
    const image=webp(i.data),thumb=i.thumbData===undefined?null:webp(i.thumbData,true);
    return use(s,'create',db=>{
      verify(db,s,i);
      const rows=db.prepare('SELECT x,y FROM photos WHERE board=?').all(s.id);if(rows.length>=128)fail('projectHomeFull');
      db.prepare('INSERT OR IGNORE INTO boards(id,revision,cover) VALUES(?,0,NULL)').run(s.id);
      const [x,y]=spot(rows);
      db.prepare('INSERT INTO photos(id,board,name,w,h,x,y,image,thumb) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(randomUUID(),s.id,name,image.width,image.height,x,y,image.data,thumb&&!image.data.equals(thumb.data)?thumb.data:null);
      return edited(db,s);
    });
  }
  async edit(i){
    const move=i?.action==='move';
    keys(i,move?['id','sourceId','revision','photoId','action','x','y']:['id','sourceId','revision','photoId','action']);inputScope(i);
    if(!uuid(i.photoId)||!['move','cover','uncover','remove'].includes(i.action)||move&&(!unit(i.x)||!unit(i.y)))fail('invalid');
    const s=await this.directory.context(i.id);if(s.sourceId!==i.sourceId)fail('factorySourceChanged');
    return use(s,'write',db=>{
      verify(db,s,i);
      if(!db||!db.prepare('SELECT 1 FROM photos WHERE id=? AND board=?').get(i.photoId,s.id))fail('projectPhotoMissing');
      if(move)db.prepare('UPDATE photos SET x=?,y=? WHERE id=? AND board=?').run(i.x,i.y,i.photoId,s.id);
      else if(i.action==='cover')db.prepare('UPDATE boards SET cover=? WHERE id=?').run(i.photoId,s.id);
      else{
        if(i.action==='uncover'&&db.prepare('SELECT cover FROM boards WHERE id=?').get(s.id)?.cover!==i.photoId)fail('projectHomeConflict');
        db.prepare('UPDATE boards SET cover=NULL WHERE id=? AND cover=?').run(s.id,i.photoId);
        if(i.action==='remove')db.prepare('DELETE FROM photos WHERE id=? AND board=?').run(i.photoId,s.id);
      }
      return edited(db,s);
    });
  }
  async image(i){
    keys(i,['id','sourceId','photoId','thumb']);
    if(!uuid(i.photoId)||!sourceOK(i.sourceId)||typeof i.thumb!=='boolean')return null;
    const s=await this.directory.context(i.id);if(s.sourceId!==i.sourceId)return null;
    return use(s,'read',db=>{
      const r=db?.prepare(i.thumb?'SELECT thumb AS b FROM photos WHERE board=? AND id=?':'SELECT image AS b FROM photos WHERE board=? AND id=?').get(s.id,i.photoId);
      return r?.b?Buffer.from(r.b.buffer,r.b.byteOffset,r.b.byteLength).toString('base64'):null;
    });
  }
}
module.exports={ProjectHomes,FILE};
