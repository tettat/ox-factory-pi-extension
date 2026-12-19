package cn.oxfactory.mobile.preview

import org.json.JSONObject

internal val mirrorId=Regex("[A-Za-z0-9_-]{1,100}")
internal data class MirrorNode(val ref:String,val kind:String,val text:String,val frame:String,val image:String,val width:Int,val height:Int)
internal data class MirrorDocument(val epoch:String,val rev:Long,val nodes:List<MirrorNode>){
    companion object {
        fun apply(old:MirrorDocument?,wire:JSONObject):MirrorDocument {
            val kind=wire.getString("kind"); val epoch=wire.getString("epoch"); val rev=wire.getLong("rev")
            require(mirrorId.matches(epoch) && rev>=0)
            if(kind=="unchanged"){require(old!=null && old.epoch==epoch && old.rev==rev);return old}
            require(kind=="full" || (kind=="delta" && old!=null && old.epoch==epoch && old.rev==wire.getLong("base") && rev>old.rev))
            val map=LinkedHashMap<String,MirrorNode>()
            if(kind=="delta")old!!.nodes.forEach{map[it.ref]=it}
            val rm=wire.optJSONArray("remove"); if(rm!=null){require(rm.length()<=1500);for(i in 0 until rm.length())map.remove(rm.getString(i))}
            val a=wire.optJSONArray("nodes");require(a!=null||kind=="delta")
            if(a!=null){require(a.length()<=1500);val seen=HashSet<String>();for(i in 0 until a.length()){
                val x=a.getJSONObject(i);val ref=x.getString("ref");val k=x.getString("kind")
                require(mirrorId.matches(ref)&&seen.add(ref)&&k in setOf("text","heading","button","link","input","image","raster"))
                val img=x.optString("image");val frame=x.optString("frame");val text=x.optString("text")
                require(text.length<=16000 && (img.isEmpty() || (k in setOf("image","raster") && img.length<=550000 && (img.startsWith("data:image/jpeg;base64,")||img.startsWith("data:image/webp;base64,")))))
                if(k=="raster")require(mirrorId.matches(frame))
                map[ref]=MirrorNode(ref,k,text,frame,img,x.optInt("width",1).coerceIn(1,4096),x.optInt("height",1).coerceIn(1,4096))
            }}
            require(map.size<=1500 && map.values.sumOf { it.image.length.toLong()+it.text.length } <= 2500000)
            val order=wire.optJSONArray("order");val result=if(order==null) map.values.toList() else {
                require(order.length()==map.size);val keys=(0 until order.length()).map{order.getString(it)}
                require(keys.toSet()==map.keys);keys.map{map.getValue(it)}
            }
            return MirrorDocument(epoch,rev,result)
        }
    }
}
