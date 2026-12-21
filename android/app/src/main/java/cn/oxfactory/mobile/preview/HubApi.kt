package cn.oxfactory.mobile.preview

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Cookies, never the password. The Android Keystore key cannot be exported or backed up. */
interface CookieStorage { fun read(): JSONObject; fun write(value: JSONObject) }
class SessionVault(context: Context) : CookieStorage {
    private val file = AtomicFile(File(context.noBackupFilesDir, "hub-session.bin"))
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey("ox-hub-session-v1", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("ox-hub-session-v1", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }
    @Synchronized override fun read(): JSONObject = if(!file.baseFile.exists()) JSONObject() else {
        val raw = file.readFully(); require(raw.size > 28)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw.copyOfRange(0,12)))
        JSONObject(String(cipher.doFinal(raw.copyOfRange(12,raw.size)), Charsets.UTF_8))
    }
    @Synchronized override fun write(value: JSONObject) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val bytes = cipher.iv + cipher.doFinal(value.toString().toByteArray())
        val out = file.startWrite()
        try { out.write(bytes); file.finishWrite(out) } catch(e: Exception) { file.failWrite(out); throw e }
    }
}

class HubFailure(val status: Int, val code: String, val uncertain: Boolean = false) : IOException(
    when {
        status == 401 && code=="PAIRING_INVALID_OR_EXPIRED" -> "密码或配对码无效，请检查后重试"
        status == 401 -> "登录已到期，请重新连接"
        code == "LAN_NETWORK_CHANGED" -> "已离开受信任的局域网，请返回员工列表切换公网"
        code == "SESSION_UNSUPPORTED" -> "这台电脑或中转尚未更新会话功能"
        code == "SESSION_BUSY" -> "电脑正在处理上一条消息，请稍后再发"
        code == "SESSION_EMPTY_SOURCE" -> "还没有能带入独立提问的对话内容"
        code == "SESSION_NOT_FOUND" -> "找不到这个会话，请返回列表刷新"
        code == "SESSION_BINDING" -> "电脑上的原会话尚未恢复，请在电脑上检查"
        code == "SESSION_CONFLICT" -> "会话状态已变，请刷新后重试"
        code in setOf("DESKTOP_UNAVAILABLE","DEVICE_OFFLINE") -> "电脑未连接"
        code == "SESSION_TIMEOUT" -> "未收到电脑回执，可重试"
        code == "INVALID_SESSION_TEXT" -> "消息为空，或超过单次传输大小"
        code == "SESSION_SCOPE_DENIED" -> "当前连接无权访问这台电脑的会话"
        status == 403 -> "当前账号或设备没有此操作权限"
        status == 429 -> "工厂正忙，稍后重试"
        code == "TIMEOUT" -> "暂未收到回执，可在发送记录中查询"
        code == "BACKGROUND_BUSY" -> "后台更新稍后继续"
        code == "USAGE_BUSY" -> "统计正在更新，请稍后再试"
        code=="QUEUE_MESSAGE_MOVED" -> "消息已离开队列，未执行操作"
        code=="QUEUE_CONTROL_UNAVAILABLE" -> "此设备暂不支持操作排队消息"
        code=="QUEUE_CONTROL_DENIED" -> "只能操作自己发送的排队消息"
        code.contains("STEER") -> "暂时无法插话，请改用保持排队"
        status == 404 -> "内容暂时无法找到，请刷新后重试"
        else -> "暂时无法完成，请稍后重试"
    }
)

/** A closed idle socket is not a failed login or an HTTP rejection. Restrict
 * recovery to transport EOF/socket failures, never TLS, timeout or bad data. */
private fun recoverableReadFailure(error: IOException): Boolean {
    val causes=generateSequence<Throwable>(error){it.cause}.take(8).toList()
    return causes.none {it is HubFailure || it is javax.net.ssl.SSLException || it is java.io.InterruptedIOException || it is java.net.ProtocolException} &&
        causes.any {it is java.io.EOFException || it is java.net.SocketException}
}

class HubApi(val origin: String, private val vault: CookieStorage, val realtimeEnabled:Boolean = false, configure: (OkHttpClient.Builder)->Unit = {}) {
    init { require(normalizeHub(origin)==origin) }
    @Volatile var csrf = ""
    private val secureOrigin=origin.startsWith("https://")
    private val sessionCookieName=if(secureOrigin) "__Host-oxmobile" else "oxmobile-lan"
    private fun allowedCookie(cookie: Cookie,url:HttpUrl) = cookie.name==sessionCookieName && cookie.hostOnly && cookie.domain==url.host && cookie.path=="/" && cookie.httpOnly && cookie.secure==secureOrigin
    private val cookieJar = object : CookieJar {
        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            synchronized(vault) {
                val all = vault.read()
                val current = all.arr(origin).let { a -> (0 until a.length()).mapNotNull { Cookie.parse(url,a.optString(it)) } }.toMutableList()
                cookies.filter { allowedCookie(it,url) }.forEach { c ->
                    current.removeAll { it.name == c.name && it.path == c.path }; if(c.expiresAt > System.currentTimeMillis()) current.add(c)
                }
                all.put(origin, JSONArray(current.map { it.toString() })); vault.write(all)
            }
        }
        override fun loadForRequest(url: HttpUrl): List<Cookie> = synchronized(vault) {
            val a = vault.read().arr(origin)
            (0 until a.length()).mapNotNull { Cookie.parse(url,a.optString(it)) }.filter { allowedCookie(it,url) && it.matches(url) && it.expiresAt > System.currentTimeMillis() }
        }
    }
    private val client = OkHttpClient.Builder().cookieJar(cookieJar).followRedirects(false).followSslRedirects(false)
        .connectTimeout(15,TimeUnit.SECONDS).readTimeout(30,TimeUnit.SECONDS).callTimeout(40,TimeUnit.SECONDS)
        .retryOnConnectionFailure(false).apply(configure).build()
    // A voice gesture can outlive the LAN server's HTTP keep-alive. A mutation
    // must not consume a stale idle GET socket, and must NEVER be auto-replayed.
    // Use a separate no-idle pool; keep GET/WS pooling and cookie/CSRF identical.
    private val freshClient=client.newBuilder().connectionPool(ConnectionPool(0,1,TimeUnit.SECONDS)).build()
    var onRealtimeEvent:((String)->Unit)?=null
    // Only receives action names, operation IDs and typed failures; never a body.
    var onDiagnosticCommand:((String,String,String)->((Throwable?,Long)->Unit))?=null
    private val realtime=if(realtimeEnabled) HubRealtime(client.newBuilder().pingInterval(15,TimeUnit.SECONDS).build(),origin){onRealtimeEvent?.invoke(it)} else null
    val realtimeConnected get()=realtime?.ready==true
    fun realtimeVersion(topic:String)=realtime?.version(topic)?:0L
    suspend fun waitRealtime(topic:String,since:Long,millis:Long) {
        if(realtime?.ready==true)realtime.awaitChange(topic,since,millis) else delay(if(realtimeEnabled)millis.coerceAtMost(3000) else millis)
    }
    @Volatile private var toolsAt=0L
    @Volatile internal var routeAllowed:()->Boolean = {true}
    fun phase(name:String){realtime?.mode=name}
    fun rest(){if(System.currentTimeMillis()-toolsAt>45_000)realtime?.sleepIfIdle()}
    fun close(){realtime?.close()}
    suspend fun request(path: String, body: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        if(!routeAllowed())throw HubFailure(503,"LAN_NETWORK_CHANGED")
        require(path.startsWith("/api/") && !path.contains("..") && !path.contains("\\"))
        if(path.startsWith("/api/device-tools/"))toolsAt=System.currentTimeMillis()
        // Reads can fall back once. Never replay a possibly submitted mutation.
        if(path !in listOf("/api/login","/api/logout") && (body==null || body.toString().length<512*1024)) {
            try { realtime?.request(path,body,csrf)?.let{return@withContext it} }
            catch(e:HubFailure) {
                if(body!=null || e.code !in setOf("REALTIME_TIMEOUT","REALTIME_DISCONNECTED","STATE_REBASE"))throw e
            }
        }
        if(!routeAllowed())throw HubFailure(503,"LAN_NETWORK_CHANGED")
        val builder = Request.Builder().url(origin + path).header("Origin",origin).header("Accept","application/json")
        if(body != null) {
            if(csrf.isNotBlank()) builder.header("x-ox-csrf",csrf)
            builder.post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        }
        val request=builder.build()
        repeat(2) { attempt ->
            try {
                if(!routeAllowed())throw HubFailure(503,"LAN_NETWORK_CHANGED")
                // A read recovery must REALLY open fresh, not pick a second
                // stale idle socket from the same pool. Writes still run once.
                return@withContext (if(body==null&&attempt==0)client else freshClient).newCall(request).execute().use { r ->
                    val responseBody = r.body ?: throw IOException("空回执")
                    val max = 12L*1024*1024
                    if(responseBody.contentLength() > max) throw IOException("回执过大")
                    val source = responseBody.source(); if(source.request(max+1)) throw IOException("回执过大")
                    val data = runCatching { JSONObject(source.readUtf8()) }.getOrElse { throw HubFailure(r.code,"INVALID_RESPONSE",body != null) }
                    if(!r.isSuccessful) throw HubFailure(r.code,data.str("error").ifBlank { data.str("code","HTTP_${r.code}") },data.optBoolean("mayHaveExecuted"))
                    data
                }
            }catch(error:IOException) {
                // GET only, one fresh attempt. Do not enable generic OkHttp
                // replay: POST may already have submitted a user's operation.
                if(body!=null || attempt!=0 || !recoverableReadFailure(error))throw error
                ensureActive();delay(150)
            }
        }
        error("读取失败")
    }
    suspend fun me(): JSONObject = request("/api/me").also { csrf = it.str("csrf") }
    fun hasSavedSession(): Boolean = cookieJar.loadForRequest(origin.toHttpUrl()).any { it.name == sessionCookieName }
    /** Reuse only this exact origin's encrypted session. Never reuse another Hub's password or cookie. */
    suspend fun connect(code: String = ""): JSONObject {
        if(hasSavedSession()) {
            try { return me() }
            catch(e: HubFailure) {
                // Offline, throttling and server errors are not evidence of logout. Keep the session.
                if(e.status != 401 || code.isBlank()) throw e
            }
        }
        require(code.isNotBlank()) { "首次连接此入口，请输入配对密码" }
        return login(code.trim())
    }
    suspend fun login(code: String): JSONObject { request("/api/login",json("code" to code,"name" to "牛马工厂 Android")); return me() }
    suspend fun logout() { request("/api/logout",JSONObject()); close(); synchronized(vault) { vault.write(vault.read().apply { remove(origin) }) }; csrf="" }
    suspend fun submit(envelope: JSONObject) = request("/api/commands",envelope).obj("command")
    suspend fun receipt(id: String) = request("/api/commands/$id").obj("command")
    /** Explicit user retry only. Reconcile first; missing receipt reuses the
     * original business ID and body, which the factory also deduplicates. */
    suspend fun retryOriginal(envelope:JSONObject):JSONObject {
        val received=try {receipt(envelope.getString("id"))}catch(e:HubFailure){if(e.status!=404 || e.code!="NOT_FOUND")throw e;null}
        return awaitReceipt(received ?: submit(JSONObject(envelope.toString()).put("createdAt",System.currentTimeMillis())))
    }
    suspend fun acknowledgeImage(id:String) {
        // Older paired Hubs have a short transient TTL but no ACK route.
        // Cleanup failure cannot invalidate already verified local bytes.
        try {request("/api/commands/$id/ack",JSONObject())} catch(e:kotlinx.coroutines.CancellationException){throw e} catch(_:Exception){}
    }
    suspend fun awaitReceipt(initial: JSONObject, maxMillis: Long = 100_000, slowRead: Boolean = false): JSONObject {
        var command = initial; val end = System.currentTimeMillis()+maxMillis; var attempt=0
        while(command.str("state") !in listOf("done","failed")) {
            if(System.currentTimeMillis() > end) throw HubFailure(408,"TIMEOUT",true)
            val id=command.str("id")
            if(realtimeConnected)realtime?.awaitReceipt(id,if(attempt++==0)2400 else 5500)
            else delay(if(slowRead) usageReceiptDelay(attempt++) else 900)
            command=receipt(id)
        }
        val result = command.obj("result")
        if(command.str("state") == "failed" || !result.optBoolean("ok")) throw HubFailure(400,result.str("error","COMMAND_FAILED"),result.optBoolean("mayHaveExecuted"))
        return result.obj("data")
    }
    suspend fun command(device: String, action: String, body: JSONObject, background: Boolean = false): JSONObject {
        require(!background || action == "worker.detail" && !body.optBoolean("readHistory")) {
            "Background flag is reserved for worker detail previews"
        }
        val envelope = envelope(device,action,body); if(background) envelope.put("background",true)
        val observe=if(action in diagnosticActions)onDiagnosticCommand?.invoke(device,action,envelope.str("id")) else null
        val started=System.nanoTime()
        try {
            val data=try {
                awaitReceipt(submit(envelope),slowRead=action=="usage.read")
            } catch(e:IOException) {
                if(action!="desktop.approval.reply" || e is HubFailure && !e.uncertain && e.status<500)throw e
                // A lost ACK isn't another vote. Look up exactly this command, never issue another POST.
                awaitReceipt(receipt(envelope.str("id")),maxMillis=10000)
            }
            return data.also {
                runCatching{observe?.invoke(null,(System.nanoTime()-started)/1_000_000)}
            }
        } catch(e:kotlinx.coroutines.CancellationException){throw e}
        catch(e:Exception){runCatching{observe?.invoke(e,(System.nanoTime()-started)/1_000_000)};throw e}
    }
    companion object {
        private val diagnosticActions=setOf("worker.detail","worker.attention.read","worker.attention.update","usage.read","job.detail","project.detail","project.doc",
            "image.read","image.preview","image.read.part","image.upload.start","image.upload.part","image.upload.finish","talk.queue.control","talk.queue.status","desktop.approval.reply")
        fun envelope(device: String, action: String, body: JSONObject) = json("id" to UUID.randomUUID().toString(),"deviceId" to device,"action" to action,"body" to body,"createdAt" to System.currentTimeMillis())
    }
}
