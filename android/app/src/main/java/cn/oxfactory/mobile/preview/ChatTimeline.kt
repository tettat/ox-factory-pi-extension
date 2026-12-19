package cn.oxfactory.mobile.preview

data class ChatTimelineRow(val id:String,val time:Long,val message:MessageEntry?=null,val delivery:Delivery?=null)
/** Failed sends occupy their original time, not a permanent slot at the bottom. */
fun chatTimeline(messages:List<MessageEntry>,deliveries:List<Delivery>):List<ChatTimelineRow> =
    (messages.map {ChatTimelineRow(it.id,it.time,message=it)} + deliveries.filter {!it.hidden}.map {ChatTimelineRow("delivery:${it.id}",it.created,delivery=it)})
        .sortedWith { a,b ->
            // Preserve the existing question -> live segments -> final answer
            // tie-breaks. A lexical row ID must not put a question after its
            // answer when the server gives them the same timestamp.
            messageChronology.compare(b.message ?: MessageEntry(b.id,"",b.time,human=true,kind="request"),
                a.message ?: MessageEntry(a.id,"",a.time,human=true,kind="request"))
        }
