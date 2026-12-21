package cn.oxfactory.mobile.preview

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/** Private app storage; no TTL, account + hub + device + employee isolation. */
class LocalStore(context: Context, name:String="factory-v1.db") : SQLiteOpenHelper(context,name,null,3) {
    init { setWriteAheadLoggingEnabled(true) }
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execSQL("CREATE TABLE messages (scope TEXT, id TEXT, time INTEGER, value TEXT NOT NULL, PRIMARY KEY(scope,id))")
        db.execSQL("CREATE INDEX message_time ON messages(scope,time)")
        db.execSQL("CREATE TABLE delivery (id TEXT PRIMARY KEY, account TEXT, device TEXT, worker TEXT, envelope TEXT, phase TEXT, error TEXT, created INTEGER, files TEXT, result TEXT)")
        createScopeIndex(db)
        createImageUploads(db)
    }
    private fun createScopeIndex(db:SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS message_scopes (scope TEXT PRIMARY KEY, account TEXT NOT NULL)")
        db.execSQL("CREATE INDEX IF NOT EXISTS message_scope_account ON message_scopes(account)")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {
        if(old<3)createImageUploads(db)
        if(old<2) {
            createScopeIndex(db)
            // Legacy scope hashes cannot be reversed. Attribute only known
            // account/device/worker tuples, never guess another account's data.
            db.rawQuery("SELECT key,value FROM kv WHERE key LIKE 'state:%'",null).use {c->
                while(c.moveToNext()) {
                    val account=c.getString(0).removePrefix("state:")
                    val devices=runCatching {JSONObject(c.getString(1)).arr("devices").objects().map(HubDevice::from)}.getOrDefault(emptyList())
                    devices.forEach {d->d.workers.forEach {w->registerScope(db,account,conversationScope(account,d.id,w.id))}}
                }
            }
        }
    }
    private fun createImageUploads(db:SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS image_uploads (key TEXT PRIMARY KEY, account TEXT NOT NULL, value TEXT NOT NULL)")
        db.execSQL("CREATE INDEX IF NOT EXISTS image_upload_account ON image_uploads(account)")
    }
    @Synchronized fun imageUpload(upload:ImageUpload) {
        writableDatabase.insertWithOnConflict("image_uploads",null,ContentValues().apply {
            put("key",upload.key);put("account",upload.account);put("value",upload.toJson().toString())
        },SQLiteDatabase.CONFLICT_REPLACE)
    }
    @Synchronized fun imageUploads(account:String):List<ImageUpload> = readableDatabase.rawQuery("SELECT value FROM image_uploads WHERE account=?",arrayOf(account)).use {c->
        buildList {while(c.moveToNext())add(ImageUpload.from(JSONObject(c.getString(0))))}
    }
    @Synchronized fun imageUpload(key:String):ImageUpload? = readableDatabase.rawQuery("SELECT value FROM image_uploads WHERE key=?",arrayOf(key)).use {c->
        if(c.moveToFirst())ImageUpload.from(JSONObject(c.getString(0))) else null
    }
    private fun registerScope(db:SQLiteDatabase,account:String,scope:String) {
        db.insertWithOnConflict("message_scopes",null,ContentValues().apply {put("scope",scope);put("account",account)},SQLiteDatabase.CONFLICT_IGNORE)
    }
    @Synchronized fun put(key: String,value: String) { writableDatabase.insertWithOnConflict("kv",null,ContentValues().apply { put("key",key); put("value",value) },SQLiteDatabase.CONFLICT_REPLACE) }
    @Synchronized fun sessionOperation(key:String):String = get(key).ifBlank {
        java.util.UUID.randomUUID().toString().also { put(key,it) }
    }
    @Synchronized fun finishSessionOperation(key:String,op:String) {
        writableDatabase.delete("kv","key=? AND value=?",arrayOf(key,op))
    }
    @Synchronized fun cacheSessionPage(account:String,generation:Long,key:String,value:String){
        if(cacheGeneration(account)==generation)put(key,value)
    }
    @Synchronized fun get(key: String,default: String = "") = readableDatabase.rawQuery("SELECT value FROM kv WHERE key=?", arrayOf(key)).use { if(it.moveToFirst()) it.getString(0) else default }
    @Synchronized fun entries(scope: String): List<MessageEntry> = readableDatabase.rawQuery("SELECT value FROM messages WHERE scope=? ORDER BY time,id",arrayOf(scope)).use { c -> buildList { while(c.moveToNext()) add(MessageEntry.from(JSONObject(c.getString(0)))) } }
    // Read only one local keyset page. No OFFSET scan of all earlier JSON
    // and no schema migration. Mail stays separate from chat page boundaries.
    @Synchronized fun chatPage(scope:String,before:LocalBoundary?=null):LocalChatPage {
        val args=if(before==null)arrayOf(scope) else arrayOf(scope,before.time.toString(),before.time.toString(),before.id)
        val bound=if(before==null)"" else " AND time<=? AND (time<? OR id<?)"
        val sql="SELECT value FROM messages WHERE scope=? AND id NOT GLOB 'message:*'"+bound+
            " ORDER BY time DESC,id DESC LIMIT ${CHAT_PAGE_SIZE+1}"
        val page=readableDatabase.rawQuery(sql,args).use {c->buildList {
            while(c.moveToNext())add(MessageEntry.from(JSONObject(c.getString(0))))
        }}
        val rows=page.take(CHAT_PAGE_SIZE)
        val next=if(page.size>CHAT_PAGE_SIZE)rows.last().let {LocalBoundary(it.time,it.id)} else null
        return LocalChatPage(withParents(scope,rows),next)
    }
    @Synchronized fun mailbox(scope:String)=readableDatabase.rawQuery(
        "SELECT value FROM messages WHERE scope=? AND id GLOB 'message:*'", arrayOf(scope)
    ).use {c->buildList {while(c.moveToNext())add(MessageEntry.from(JSONObject(c.getString(0))))}}

    private fun readIds(scope:String, ids:Set<String>):List<MessageEntry> = ids.chunked(200).flatMap {chunk->
        val sql="SELECT value FROM messages WHERE scope=? AND id IN ("+chunk.joinToString(","){"?"}+")"
        readableDatabase.rawQuery(sql,(listOf(scope)+chunk).toTypedArray()).use { c->buildList {
            while(c.moveToNext())add(MessageEntry.from(JSONObject(c.getString(0))))
        }}
    }
    // A progress block can straddle pages. Always include its terminal barrier.
    private fun withParents(scope:String,rows:List<MessageEntry>):List<MessageEntry> {
        val ids=rows.filter {it.kind=="progress" && it.jobId.isNotEmpty()}.map {"job:"+it.jobId}.toSet()-rows.map {it.id}.toSet()
        return if(ids.isEmpty())rows else rows+readIds(scope,ids)
    }
    @Synchronized fun canonical(scope:String,rows:List<MessageEntry>)=
        withParents(scope,readIds(scope,rows.map {it.id}.toSet()))
    @Synchronized fun merge(scope: String,entries: List<MessageEntry>) {
        val db = writableDatabase; db.beginTransaction()
        try {
            entries.forEach { next ->
                val old = db.rawQuery("SELECT value FROM messages WHERE scope=? AND id=?",arrayOf(scope,next.id)).use { c -> if(c.moveToFirst()) MessageEntry.from(JSONObject(c.getString(0))) else null }
                val merged = mergeEntry(old,next)
                db.insertWithOnConflict("messages",null,ContentValues().apply { put("scope",scope); put("id",merged.id); put("time",merged.time); put("value",merged.toJson().toString()) },SQLiteDatabase.CONFLICT_REPLACE)
            }; db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }
    @Synchronized fun cacheGeneration(account:String):Long = get("cache-generation:$account","0").toLongOrNull() ?: 0L
    @Synchronized fun mergeScoped(account:String,scope:String,entries:List<MessageEntry>,expectedGeneration:Long):Boolean {
        val db=writableDatabase;db.beginTransaction()
        try {
            if(cacheGeneration(account)!=expectedGeneration)return false
            registerScope(db,account,scope);if(entries.isNotEmpty())merge(scope,entries);db.setTransactionSuccessful();return true
        } finally {db.endTransaction()}
    }
    @Synchronized fun delivery(d: Delivery) { writableDatabase.insertWithOnConflict("delivery",null,ContentValues().apply {
        put("id",d.id); put("account",d.account); put("device",d.device); put("worker",d.worker); put("envelope",d.envelope); put("phase",d.phase); put("error",d.error); put("created",d.created); put("files",d.files); put("result",d.result)
    },SQLiteDatabase.CONFLICT_REPLACE) }
    @Synchronized fun deliveries(account: String) = readableDatabase.rawQuery("SELECT id,account,device,worker,envelope,phase,error,created,files,result FROM delivery WHERE account=? ORDER BY created DESC",arrayOf(account)).use { c -> buildList {
        while(c.moveToNext()) add(Delivery(c.getString(0),c.getString(1),c.getString(2),c.getString(3),c.getString(4),c.getString(5),c.getString(6),c.getLong(7),c.getString(8),c.getString(9),get("delivery-hidden:$account:${c.getString(0)}")=="true"))
    } }
    @Synchronized fun clearMessages(account: String,devices: List<HubDevice>):List<String> {
        val db=writableDatabase;db.beginTransaction()
        try {
            devices.forEach {d->d.workers.forEach {w->registerScope(db,account,conversationScope(account,d.id,w.id))}}
            val scopes=db.rawQuery("SELECT scope FROM message_scopes WHERE account=?",arrayOf(account)).use {c->buildList {while(c.moveToNext())add(c.getString(0))}}
            scopes.forEach {scope->
                db.delete("messages","scope=?",arrayOf(scope))
                db.delete("kv","key IN (?,?)",arrayOf("preview-state:$scope","visited:$scope"))
            }
            db.delete("kv","key LIKE ?",arrayOf("quota:$account:%"))
            db.delete("kv","key LIKE ?",arrayOf("session-page:$account:%"))
            put("cache-generation:$account",(cacheGeneration(account)+1).toString())
            db.setTransactionSuccessful();return scopes
        } finally {db.endTransaction()}
    }
}
