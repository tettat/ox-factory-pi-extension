package cn.oxfactory.mobile.preview

/** User intent is scoped to the existing paired session, not connection liveness. */
internal class PhoneControlIntent(private val read:(String)->Boolean,private val write:(String,Boolean)->Unit,lastScope:String="") {
    var scope=lastScope; private set
    var attached=false; private set
    var enabled=lastScope.isNotBlank()&&read(lastScope); private set
    fun bind(key:String) {
        attached=key.isNotBlank()
        if(attached){scope=key;enabled=read(key)} // logout/auth loss only suspends; another session never inherits consent
    }
    fun choose(value:Boolean) {
        if(scope.isBlank())return
        write(scope,value);enabled=value
    }
    fun mayConnect()=attached&&enabled
}
