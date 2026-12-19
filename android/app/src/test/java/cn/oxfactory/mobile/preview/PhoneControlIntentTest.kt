package cn.oxfactory.mobile.preview
import org.junit.Assert.*
import org.junit.Test
class PhoneControlIntentTest {
    private val prefs=mutableMapOf<String,Boolean>()
    private fun model(last:String="")=PhoneControlIntent({prefs[it]?:false},{k,v->prefs[k]=v},last)
    @Test fun defaultIsOff(){val m=model();m.bind("hub/session");assertFalse(m.enabled)}
    @Test fun rebindSameSessionKeepsOn(){val m=model();m.bind("a");m.choose(true);m.bind("a");assertTrue(m.mayConnect())}
    @Test fun temporaryDetachPreservesIntentButStopsAuthority(){val m=model();m.bind("a");m.choose(true);m.bind("");assertTrue(m.enabled);assertFalse(m.mayConnect());m.bind("a");assertTrue(m.mayConnect())}
    @Test fun processRecreationWaitsForAuthenticatedBinding(){val m=model();m.bind("a");m.choose(true);val n=model("a");assertTrue(n.enabled);assertFalse(n.mayConnect());n.bind("a");assertTrue(n.mayConnect())}
    @Test fun anotherHubOrNewLoginCannotInheritOn(){val m=model();m.bind("a");m.choose(true);m.bind("b");assertFalse(m.enabled);m.bind("a");assertTrue(m.enabled)}
    @Test fun explicitOffIsPersistentEvenWhenDetached(){val m=model();m.bind("a");m.choose(true);m.bind("");m.choose(false);m.bind("a");assertFalse(m.enabled);assertFalse(model("a").enabled)}
    @Test fun unknownScopeCannotBeEnabled(){val m=model();m.choose(true);assertFalse(m.enabled);assertTrue(prefs.isEmpty())}
}
