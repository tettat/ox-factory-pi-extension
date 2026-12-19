package cn.oxfactory.mobile.preview

import cn.oxfactory.mobile.preview.voice.*
import cn.oxfactory.mobile.preview.voice.BubbleGesture.Effect.*
import org.junit.Assert.*
import org.junit.Test

class BubbleGestureTest {
    private fun gesture()=BubbleGesture(8f,96f,12f,550)
    @Test fun tapOpensWithoutVoice(){val g=gesture();g.down(0f,0f,0);assertEquals(listOf(Open),g.up(100));assertTrue(g.tick(900).isEmpty())}
    @Test fun stillPressRecordsOnce(){val g=gesture();g.down(0f,0f,0);assertTrue(g.tick(549).isEmpty());assertEquals(listOf(StartVoice),g.tick(550));assertTrue(g.tick(900).isEmpty());assertEquals(listOf(Release(false)),g.up(1000))}
    @Test fun sameTouchDragPauseMayRecord(){val g=gesture();g.down(0f,0f,0);assertEquals(listOf(Drag(40f,0f)),g.move(40f,0f,400));g.move(80f,0f,800);assertTrue(g.tick(1000).isEmpty());assertEquals(listOf(StartVoice),g.tick(1350))}
    @Test fun continuingMovementResetsDwell(){val g=gesture();g.down(0f,0f,0);for(i in 1..20){g.move(i*15f,0f,i*200L);assertTrue(g.tick(i*200L+100).isEmpty())}}
    @Test fun dragUpOnlyDocks(){val g=gesture();g.down(0f,0f,0);g.move(90f,0f,200);assertEquals(listOf(Dock),g.up(300));assertTrue(g.tick(10000).isEmpty())}
    @Test fun tinyJitterAllowsLongPress(){val g=gesture();g.down(0f,0f,0);g.move(2f,3f,490);assertEquals(listOf(StartVoice),g.tick(550))}
    @Test fun slowCumulativeMovementResets(){val g=gesture();g.down(0f,0f,0);for(i in 1..10)g.move(i.toFloat(),0f,i*40L);assertTrue(g.tick(550).isEmpty())}
    @Test fun voiceLocksPositionAndUsesFixedAnchor(){val g=gesture();g.down(20f,30f,0);g.tick(550);assertEquals(listOf(CancelHint(true)),g.move(120f,30f,700));assertTrue(g.move(110f,30f,750).isEmpty());assertEquals(listOf(CancelHint(false)),g.move(90f,30f,800));assertEquals(listOf(Release(false)),g.up(900))}
    @Test fun outsideReleaseCancels(){val g=gesture();g.down(0f,0f,0);g.tick(550);g.move(120f,0f,800);assertEquals(listOf(Release(true)),g.up(900))}
    @Test fun interruptCancels(){val g=gesture();g.down(0f,0f,0);g.tick(550);assertEquals(listOf(Release(true)),g.abort());assertTrue(g.up(1000).isEmpty())}
    @Test fun finalBeforeUpWaits(){val g=VoiceCommitGate();assertNull(g.result("你好"));assertEquals("你好",g.release(false));assertNull(g.result("重复"));assertNull(g.release(false))}
    @Test fun upBeforeFinalWaits(){val g=VoiceCommitGate();assertNull(g.release(false));assertEquals("你好",g.result("你好"));assertNull(g.result("你好"))}
    @Test fun cancelSuppressesLateFinal(){val g=VoiceCommitGate();g.release(true);assertNull(g.result("绝不能发送"));assertNull(g.release(false))}
    @Test fun stopOrFailureNeverSends(){val g=VoiceCommitGate();g.result("未确认");g.cancel();assertNull(g.release(false))}
    @Test fun silenceNeverSends(){val g=VoiceCommitGate();g.release(false);assertNull(g.result("  "))}
    @Test fun chineseSpacesNotEnglishWords(){assertEquals("请帮我打开 APP store",cleanVoiceText(" 请 帮 我 打 开 APP store "))}
}
