package cn.oxfactory.mobile.preview

import cn.oxfactory.phonecontrol.*
import org.json.*

/** Host-only authority envelope. Model arguments cannot supply owner or raw display ID. */
internal fun validateControlEnvelope(command:JSONObject,phone:String,computers:Set<String>,now:Long=System.currentTimeMillis()) {
    val action=command.getString("action");ControlContract.body(action,command.getJSONObject("body"))
    require(command.getString("operationId").matches(Regex("[A-Za-z0-9_-]{8,100}")))
    require(command.getString("deviceId")==phone && command.getString("sourceDeviceId") in computers)
    val created=command.getLong("createdAt");val expires=command.getLong("expiresAt")
    require(created<=now+30000&&expires>now&&expires<=created+120000&&now-created<=120000)
    val digest=toolHash(JSONArray().put(command.getString("sourceDeviceId")).put(phone).put(action).put(command.getJSONObject("body")).put(created))
    require(digest==command.getString("digest"))
}
internal suspend fun executePhoneControl(command:JSONObject,phone:String,scope:String,journal:DeviceOperationJournal,control:PhoneControlController,stillAuthorized:()->Boolean):JSONObject {
    val op=command.optString("operationId");val action=command.optString("action");val digest=command.optString("digest")
    val result=JSONObject().put("operationId",op).put("deliveryToken",command.optString("deliveryToken")).put("digest",digest)
    var reserved=false
    fun record()=JSONObject().put("digest",digest).put("createdAt",command.optLong("createdAt")).put("action",action)
    try {
        check(stillAuthorized()&&control.ready());validateControlEnvelope(command,phone,control.computers.value)
        val old=journal.get(op)
        if(old!=null){require(old.optString("digest")==digest);old.optJSONObject("result")?.let{return it};throw DeviceToolFailure("DEVICE_TOOL_UNCERTAIN",action in ControlContract.WRITES)}
        journal.put(op,record());reserved=true
        check(stillAuthorized()&&control.ready())
        val response=control.client.call(toolHash("$scope|${command.getString("sourceDeviceId")}"),action,command.getJSONObject("body"),op,command.getLong("createdAt"))
        if(!stillAuthorized())throw DeviceToolFailure("DEVICE_TOOL_REVOKED",action in ControlContract.WRITES)
        result.put("ok",response.optBoolean("ok"))
        if(response.optBoolean("ok")){
            val data=response.getJSONObject("data")
            if(action=="control.capture"&&control.frames.save(scope,command.getString("sourceDeviceId"),op,data.optString("base64")))
                data.put("chatImage","![工作屏](ox-phone-screen:$op)")
            result.put("data",data)
        }
        else result.put("error",response.optString("error","CONTROL_UNAVAILABLE")).put("mayHaveExecuted",response.optBoolean("mayHaveExecuted"))
    }catch(e:Exception){result.put("ok",false).put("error",if(e is DeviceToolFailure)e.code else "CONTROL_DENIED").put("mayHaveExecuted",(e as? DeviceToolFailure)?.mayHaveExecuted==true || reserved&&action in ControlContract.WRITES)}
    if(reserved)journal.put(op,record().put("result",result))
    return result
}
