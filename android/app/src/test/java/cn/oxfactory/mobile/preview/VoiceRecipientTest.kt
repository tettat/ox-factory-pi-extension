package cn.oxfactory.mobile.preview

import cn.oxfactory.mobile.preview.voice.*
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class VoiceRecipientTest {
    private val r=VoiceRecipient("account","https://hub.test","pc-a","worker-a","同名员工","电脑甲")
    private val d=HubDevice("pc-a","电脑甲",true,"operator",json("workers" to JSONArray().put(json("id" to "worker-a","name" to "同名员工"))))
    private val s=HubUiState(endpoint=r.origin,account=r.account,authenticated=true,devices=listOf(d),selected="a-different-computer")
    @Test fun recipientIndependentOfCurrentSelection(){assertNull(voiceRecipientProblem(s,r))}
    @Test fun sameNameElsewhereCannotSubstitute(){assertNotNull(voiceRecipientProblem(s.copy(devices=listOf(d.copy(id="pc-b"))),r));assertNotNull(voiceRecipientProblem(s,r.copy(worker="worker-b")))}
    @Test fun crossHubAndAccountDenied(){assertNotNull(voiceRecipientProblem(s.copy(endpoint="https://elsewhere.test"),r));assertNotNull(voiceRecipientProblem(s.copy(account="another-account"),r))}
    @Test fun logoutOfflineViewerDenied(){assertNotNull(voiceRecipientProblem(s.copy(authenticated=false),r));assertNotNull(voiceRecipientProblem(s.copy(devices=listOf(d.copy(online=false))),r));assertNotNull(voiceRecipientProblem(s.copy(devices=listOf(d.copy(role="viewer"))),r))}
    @Test fun draftsKeepIdentityAndStableOperation(){val v=VoiceDraft("voice-original",r,"你好");assertEquals(v,VoiceDraft.from(v.toJson()))}
}
