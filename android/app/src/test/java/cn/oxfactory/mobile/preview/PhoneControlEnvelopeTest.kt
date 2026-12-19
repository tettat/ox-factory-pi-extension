package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneControlEnvelopeTest {
    private val now=1793690000000L
    private fun command(action:String="control.apps",body:JSONObject=JSONObject()):JSONObject {
        return JSONObject().put("operationId","operation_control_1").put("deviceId","phone_test").put("sourceDeviceId","factory_test")
            .put("createdAt",now).put("expiresAt",now+120000).put("action",action).put("body",body)
            .put("digest",toolHash(JSONArray().put("factory_test").put("phone_test").put(action).put(body).put(now)))
    }
    private fun validate(c:JSONObject,pcs:Set<String> = setOf("factory_test"))=validateControlEnvelope(c,"phone_test",pcs,now)
    private fun reject(c:JSONObject,pcs:Set<String> = setOf("factory_test")){try {validate(c,pcs);fail("accepted")}catch(_:IllegalArgumentException){}}
    @Test fun trustedEnvelopeAccepted(){validate(command())}
    @Test fun anotherPhoneOrPcCannotBorrowGrant(){reject(command().put("deviceId","phone_other"));reject(command().put("sourceDeviceId","other_factory"));reject(command(),emptySet())}
    @Test fun modifiedBodyCannotReuseDigest(){reject(command("control.open",JSONObject().put("package","com.example.app")).apply {getJSONObject("body").put("package","com.other.app")})}
    @Test fun expiredOrFutureCommandsRejected(){reject(command().put("expiresAt",now));reject(command().put("createdAt",now+30001));reject(command().put("expiresAt",now+120001))}
    @Test fun rawMainDisplayAndArbitraryShellRejected(){reject(command("control.capture",JSONObject().put("displayId",0)));reject(command("shell",JSONObject().put("cmd","id")))}
    @Test fun textMatchesNodeRelayDigestWithoutNormalization(){
        val body=JSONObject().put("screen","screen_"+"a".repeat(32))
            .put("frame","frame_"+"b".repeat(32)).put("text","A😀 中文 / %s\n第2行")
        val c=command("control.text",body)
        // SHA-256 of toolCanonical() from bridge/device-tools.mjs over this exact envelope.
        assertEquals("9f0612973846399823a618ddd04bfefb53749e8ea5543c535d8e026ec2fd1533",c.getString("digest"))
        validate(c)
        reject(c.apply{getJSONObject("body").put("text","A😀 中文 /  %s\n第2行")})
    }
    @Test fun frameInputIsStrictlyBounded(){reject(command("control.tap",JSONObject().put("screen","screen_"+"a".repeat(32)).put("frame","frame_"+"b".repeat(32)).put("x",720).put("y",0)))}
}
