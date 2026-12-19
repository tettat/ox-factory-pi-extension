package cn.oxfactory.mobile.preview

import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import org.json.JSONObject

internal data class QueueTarget(val account:String,val session:String,val device:String,val worker:String,val request:String,val original:String,val canSteer:Boolean)
internal fun queueTarget(s:HubUiState,device:String,worker:String,e:MessageEntry):QueueTarget? {
    if(!s.writable || s.device?.supports("talk-queue-control-v1")!=true || s.selected!=device || s.activeWorker!=worker ||
        !e.human || e.kind!="request" || !e.id.startsWith("request:") || e.queueState !in listOf("queue","steer")) return null
    val rid=e.id.removePrefix("request:")
    val d=s.deliveries.firstOrNull { it.device==device && it.worker==worker && it.account==s.account &&
            runCatching { JSONObject(it.result).obj("request").str("id")==rid && JSONObject(it.envelope).str("action")=="talk.send" }.getOrDefault(false) } ?: return null
    return QueueTarget(s.account,s.sessionId,device,worker,rid,d.id,e.queueState=="queue")
}

// Extend Android's normal text selection toolbar; returning false delegates Copy / Select all to TextView.
internal class QueueSelection(private val canSteer:Boolean,private val choose:(String)->Unit):ActionMode.Callback {
    private val steerId=0x6a530001
    private val cancelId=0x6a530002
    override fun onCreateActionMode(mode:ActionMode,menu:Menu):Boolean {
        if(canSteer)menu.add(Menu.NONE,steerId,1,"转为插话").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        menu.add(Menu.NONE,cancelId,2,"取消排队").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        return true
    }
    override fun onPrepareActionMode(mode:ActionMode,menu:Menu)=false
    override fun onDestroyActionMode(mode:ActionMode){}
    override fun onActionItemClicked(mode:ActionMode,item:MenuItem):Boolean {
        val action=when(item.itemId){steerId->"steer";cancelId->"cancel";else->return false}
        mode.finish();choose(action);return true
    }
}
