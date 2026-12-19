package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class QueueMessageControlTest {
    @Test fun onlyOriginalQueuedTalkFromSelectedPhoneAccountDeviceAndWorkerGetsActions(){
        val w="employee";val device="pc";val request="wtalk_demo1"
        val delivery=Delivery("initial-command","A",device,w,json("action" to "talk.send").toString(),"delivered","",1,
            result=json("request" to json("id" to request)).toString())
        val d=HubDevice(device,"工厂",true,"operator",json("capabilities" to org.json.JSONArray().put("talk-queue-control-v1")))
        val s=HubUiState(account="A",sessionId="S",authenticated=true,selected=device,activeWorker=w,devices=listOf(d),deliveries=listOf(delivery),lastSync=System.currentTimeMillis())
        val e=MessageEntry("request:"+request,"hi",1,true,"request","accepted",queueState="queue")
        assertTrue(queueTarget(s,device,w,e)!!.canSteer)
        assertFalse(queueTarget(s,device,w,e.copy(queueState="steer"))!!.canSteer)
        assertNull(queueTarget(s,device,w,e.copy(queueState="")))
        assertNull(queueTarget(s,device,w,e.copy(queueState="cancelled")))
        assertNull(queueTarget(s.copy(account="other"),device,w,e))
        assertNull(queueTarget(s.copy(devices=listOf(d.copy(role="viewer"))),device,w,e))
        assertNull(queueTarget(s.copy(deliveries=emptyList()),device,w,e))
        assertNull(queueTarget(s,"other",w,e))
        assertEquals(e,MessageEntry.from(e.toJson()))
    }
}
