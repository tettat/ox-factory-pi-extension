package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class DeliveryPolicyTest {
    private fun delivery(phase:String="upload_failed",action:String="talk.send",files:String="[{}]")=
        Delivery("original-id","account","pc","worker",json("id" to "original-id","action" to action,"body" to json("message" to "原消息")).toString(),phase,"",1,files)
    @Test fun interruptionDuringImagesIsResumableButNeverRepostsBusinessAfterSubmission() {
        assertEquals("upload_failed",deliveryFailurePhase("preparing",true,IOException("lost part receipt")))
        assertEquals("upload_failed",deliveryFailurePhase("preparing",true,HubFailure(503,"HUB_BUSY")))
        assertEquals("uncertain",deliveryFailurePhase("submitting",true,IOException("lost business receipt")))
        assertEquals("uncertain",deliveryFailurePhase("accepted",true,HubFailure(408,"TIMEOUT",true)))
        assertEquals("failed",deliveryFailurePhase("submitting",true,HubFailure(403,"DENIED")))
    }
    @Test fun onlyExplicitImagePreparationFailureOffersResume() {
        assertTrue(canResumeImageUpload(delivery()))
        for(phase in listOf("preparing","submitting","accepted","uncertain","delivered","failed"))assertFalse(canResumeImageUpload(delivery(phase)))
        assertFalse(canResumeImageUpload(delivery(action="task.assign")))
        assertFalse(canResumeImageUpload(delivery(files="[]")))
        assertFalse(canResumeImageUpload(delivery(files="invalid")))
    }
    @Test fun progressIsBoundedAndNeverInventedFromAnError() {
        assertNull(deliveryUploadFraction(delivery()))
        fun fraction(sent:Long,total:Long)=deliveryUploadFraction(delivery().copy(result=json("upload" to json("sent" to sent,"total" to total)).toString()))
        assertEquals(.5f,fraction(25,50)!!,.0001f)
        assertNull(fraction(51,50));assertNull(fraction(-1,50));assertNull(fraction(0,0))
    }
}
