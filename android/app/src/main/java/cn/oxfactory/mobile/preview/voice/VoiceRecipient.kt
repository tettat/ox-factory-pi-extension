package cn.oxfactory.mobile.preview.voice

import cn.oxfactory.mobile.preview.*
import org.json.JSONObject

data class VoiceRecipient(val account:String,val origin:String,val device:String,val worker:String,val name:String,val deviceName:String) {
    fun toJson()=json("account" to account,"origin" to origin,"device" to device,"worker" to worker,"name" to name,"deviceName" to deviceName)
    companion object {fun from(j:JSONObject)=VoiceRecipient(j.str("account"),j.str("origin"),j.str("device"),j.str("worker"),j.str("name"),j.str("deviceName"))}
}
fun voiceRecipientProblem(s:HubUiState,r:VoiceRecipient):String? {
    if(!s.authenticated||s.account!=r.account||s.endpoint!=r.origin)return "请先连接接线员所在的中转"
    val d=s.devices.find {it.id==r.device} ?: return "接线员所在的电脑不可访问"
    if(d.role !in listOf("owner","operator"))return "当前连接没有发送权限"
    if(d.workers.none {it.id==r.worker})return "接线员已不在这台电脑上"
    if(!d.online)return "接线员所在的电脑离线"
    return null
}
data class VoiceDraft(val id:String,val recipient:VoiceRecipient,val text:String) {
    fun toJson()=json("id" to id,"recipient" to recipient.toJson(),"text" to text)
    companion object {fun from(j:JSONObject)=VoiceDraft(j.str("id"),VoiceRecipient.from(j.obj("recipient")),j.str("text"))}
}
