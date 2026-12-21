package cn.oxfactory.mobile.preview

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Do not try a saved cleartext cookie on arbitrary networks with the same
// RFC1918 addresses. Only the OS Network explicitly trusted by the user in
// this process may be reselected. Reconnecting to a new WLAN requires opt-in.
internal fun preferredLink(origin:String,paired:Boolean,home:Boolean,broken:Boolean):String? {
    if(!paired)return null
    return when {
        origin==HOME_LAN_HTTP_ORIGIN && (!home || broken) -> CLOUD_LINK
        origin==CLOUD_LINK && home -> HOME_LAN_HTTP_ORIGIN
        else -> null
    }
}
internal class TrustedRoutes(context:Context,scope:CoroutineScope,val changed:()->Unit) {
    private val cm=context.getSystemService(ConnectivityManager::class.java)
    @Volatile private var trusted:Network?=null
    @Volatile private var pauseHomeUntil=0L
    @Volatile private var lastAttempt=0L
    @Volatile var enabled=false
        private set
    init {
        runCatching{cm.registerDefaultNetworkCallback(object:ConnectivityManager.NetworkCallback(){
            override fun onAvailable(network:Network){scope.launch{delay(900);changed()}}
            override fun onLost(network:Network){scope.launch{delay(900);changed()}}
        })}
    }
    fun wifi():Network?=runCatching{
        cm.activeNetwork?.takeIf{net->
            val caps=cm.getNetworkCapabilities(net)
            caps!=null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        }
    }.getOrNull()
    fun trust(net:Network){
        trusted=net;enabled=true;pauseHomeUntil=0;lastAttempt=0
    }
    fun disable(){enabled=false;trusted=null}
    fun home()=enabled && trusted!=null && wifi()==trusted
    fun next(origin:String,broken:Boolean):String? {
        val now=android.os.SystemClock.elapsedRealtime()
        if(!enabled || now-lastAttempt<10000 || cm.activeNetwork==null)return null
        if(origin==HOME_LAN_HTTP_ORIGIN && broken)pauseHomeUntil=now+90000
        val target=preferredLink(origin,true,home()&&now>=pauseHomeUntil,broken)?:return null
        lastAttempt=now
        return target
    }
}