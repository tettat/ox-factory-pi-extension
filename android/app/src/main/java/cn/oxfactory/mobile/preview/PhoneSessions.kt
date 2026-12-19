package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject

internal data class SessionTarget(val account:String,val device:String,val login:String){
    companion object{fun from(s:HubUiState)=SessionTarget(s.account,s.selected,s.sessionId)}
    fun pageKey(method:String,body:JSONObject):String?{
        val page=when{method=="list"&&!body.has("before")->"list";method=="get"&&!body.has("beforeSeq")->body.str("id").takeIf{it.isNotBlank()};else->null}?:return null
        return "session-page:$account:${digest(JSONArray(listOf(device,method,page)).toString())}"
    }
    fun intentKey(method:String,b:JSONObject):String{
        val args=JSONArray().put(device).put(method)
        b.keys().asSequence().sorted().forEach{args.put(it).put(b.get(it))}
        return "session-intent:$account:${digest(args.toString())}"
    }
}
internal class PhoneSessions(
    val request: suspend (String, JSONObject) -> JSONObject,
    val cached: suspend (String, JSONObject) -> JSONObject?
) {
    // Do not send the handset's chat history. The PC selects only eligible public turns.
    suspend fun branchFromWorker(worker: String) = open("branch", json("worker" to worker))
    suspend fun branchFromSession(id: String) = open("branch", json("id" to id))
    suspend fun create(title: String, provider: String) = open("create", JSONObject().apply {
        if (title.isNotBlank()) put("title", title.trim())
        if (provider.isNotBlank()) put("providerId", provider)
    })

    private suspend fun open(method: String, body: JSONObject): String {
        val id = request(method, body).getJSONObject("session").getString("id")
        require(id.isNotBlank() && id != body.str("id") && '/' !in id && ':' !in id)
        return id
    }
}
internal data class DeskSession(val id:String,val title:String,val backend:String,val model:String,val updated:Long){
    companion object {fun parse(o:JSONObject)=DeskSession(o.getString("id"),o.str("title","新会话"),o.str("providerId"),o.str("model"),o.optLong("updatedAt"))}
}
internal data class DeskTurn(val seq:Long,val state:String,val prompt:String,val answer:String,val promptSize:Int,val answerSize:Int,val error:String){
    companion object {fun parse(o:JSONObject)=DeskTurn(o.getLong("seq"),o.str("state"),o.str("prompt"),o.str("answer"),o.optInt("promptLength"),o.optInt("answerLength"),o.str("error"))}
}
internal fun sessionAccess(s:HubUiState)=when {
    !s.authenticated || s.loginRequired -> "请先连接工厂"
    s.device?.role!="owner" -> "当前连接没有会话权限"
    s.device?.online!=true -> "电脑未连接"
    s.device?.desktopSessions!=true -> "这台电脑或中转尚未更新会话功能"
    else->""
}
internal fun sessionError(e:Exception):String {
    if(e is kotlinx.coroutines.CancellationException)throw e
    return when {
        e is HubFailure && e.code in setOf("TIMEOUT", "SESSION_TIMEOUT", "COMMAND_EXPIRED") ->
            "还没收到电脑确认，请刷新会话列表后再试"
        e is HubFailure -> e.message.orEmpty()
        else -> "连接中断，点刷新重试"
    }
}
