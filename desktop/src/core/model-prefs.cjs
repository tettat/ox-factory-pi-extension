'use strict';
const {keys,fail}=require('./errors.cjs'),{hasProvider,selectedModel}=require('./catalog.cjs');
const purposes=['session','title','image'];
class ModelPrefs{
  constructor(db){this.db=db;db.exec('CREATE TABLE IF NOT EXISTS model_defaults(purpose TEXT PRIMARY KEY,provider TEXT NOT NULL,model TEXT);CREATE TABLE IF NOT EXISTS title_eligible(id TEXT PRIMARY KEY);CREATE TABLE IF NOT EXISTS title_jobs(source TEXT PRIMARY KEY,helper TEXT UNIQUE NOT NULL,op TEXT UNIQUE NOT NULL);CREATE TABLE IF NOT EXISTS native_usage(op TEXT PRIMARY KEY,input INTEGER,output INTEGER,cached INTEGER,total INTEGER);');}
  initAttempts(){this.db.exec('CREATE TABLE IF NOT EXISTS desktop_attempts(op TEXT PRIMARY KEY)');}
  get(){const out={session:null,title:null,image:null,imageAdapter:false};for(const r of this.db.prepare('SELECT * FROM model_defaults').all())if(purposes.includes(r.purpose))out[r.purpose]={providerId:r.provider,model:r.model};return out;}
  set(i){keys(i,['purpose','providerId','model']);if(!purposes.includes(i.purpose))fail('invalid');if(i.providerId===null)this.db.prepare('DELETE FROM model_defaults WHERE purpose=?').run(i.purpose);
    else{if(!hasProvider(i.providerId))fail('invalid');const model=selectedModel(i.model);this.db.prepare('INSERT OR REPLACE INTO model_defaults VALUES(?,?,?)').run(i.purpose,i.providerId,model);}return this.get();}
  resolve(i){keys(i,['purpose']);if(!purposes.includes(i.purpose))fail('invalid');return this.get()[i.purpose];}
}
module.exports={ModelPrefs};
