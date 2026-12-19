package cn.oxfactory.phonecontrol
import org.junit.Assert.*
import org.junit.Test
class ControlRecoveryTest {
    private fun step(wanted:Boolean=true,binder:Boolean=true,permission:Boolean=true,connected:Boolean=false,connecting:Boolean=false,shell:Boolean=true)=ControlRecovery.step(wanted,true,true,binder,shell,permission,connected,connecting)
    @Test fun enabledAndAlreadyAuthorizedBindsWithoutAnotherPrompt(){assertEquals(ControlRecovery.Step.BIND,step())}
    @Test fun readySurvivesNavigationRefresh(){assertEquals(ControlRecovery.Step.READY,step(connected=true))}
    @Test fun deadAgentCanRebindWithoutReplayingAnyOperation(){assertEquals(ControlRecovery.Step.BIND,step(connected=false))}
    @Test fun explicitOffNeverReconnects(){assertEquals(ControlRecovery.Step.OFF,step(wanted=false))}
    @Test fun stoppedShizukuWaitsForActivation(){assertEquals(ControlRecovery.Step.ACTIVATE,step(binder=false))}
    @Test fun permissionRevocationCannotReconnect(){assertEquals(ControlRecovery.Step.AUTHORIZE,step(permission=false,connected=true))}
    @Test fun rootDoesNotPassShellPolicy(){assertEquals(ControlRecovery.Step.SHELL_REQUIRED,step(shell=false))}
    @Test fun parallelBindIsNotCreated(){assertEquals(ControlRecovery.Step.BINDING,step(connecting=true))}
    @Test fun retryBackoffIsBounded(){assertEquals(listOf(1000L,2000L,5000L,10000L,20000L,30000L,30000L),(0..6).map(ControlRecovery::delay))}
}
