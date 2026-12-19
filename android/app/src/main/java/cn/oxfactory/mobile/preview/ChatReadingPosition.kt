package cn.oxfactory.mobile.preview

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*

internal data class ReadingItem(val key:Any,val size:Int)
internal data class ReadingLayout(val index:Int,val offset:Int,val width:Int,val height:Int,val scrolling:Boolean,val items:List<ReadingItem>)

internal fun followInsertedReply(previous:ReadingLayout?,current:ReadingLayout,threshold:Int):Boolean =
    previous!=null&&!previous.scrolling&&!current.scrolling&&previous.index==0&&previous.offset<=threshold&&current.index>0&&
        previous.items.firstOrNull()?.key==current.items.firstOrNull()?.key

/** In a reversed chat list, a growing bubble otherwise moves its old lines up.
 * Keep the visible text anchored, but never fight a gesture or screen resize. */
internal fun readingHeightAdjustment(previous:ReadingLayout?,current:ReadingLayout,threshold:Int):Int {
    if(previous==null||current.scrolling||previous.scrolling||previous.width!=current.width||previous.height!=current.height)return 0
    if(previous.index==0&&previous.offset<=threshold)return 0
    if(previous.items.firstOrNull()?.key!=current.items.firstOrNull()?.key)return 0
    val oldSizes=previous.items.associate {it.key to it.size}
    return current.items.sumOf {item->oldSizes[item.key]?.let {item.size-it}?:0}
}

@Composable internal fun PreserveChatReadingPosition(list:LazyListState,threshold:Int) {
    LaunchedEffect(list,threshold) {
        var previous:ReadingLayout?=null
        snapshotFlow {
            val layout=list.layoutInfo
            ReadingLayout(list.firstVisibleItemIndex,list.firstVisibleItemScrollOffset,layout.viewportSize.width,layout.viewportSize.height,
                list.isScrollInProgress,layout.visibleItemsInfo.filter {it.index>=list.firstVisibleItemIndex}.map {ReadingItem(it.key,it.size)})
        }.collect {current->
            val follow=followInsertedReply(previous,current,threshold)
            val adjustment=readingHeightAdjustment(previous,current,threshold)
            previous=current
            // Compare with the pre-insertion position. By this layout pass the
            // old last bubble already has a larger index due to stable keys.
            if(follow)list.requestScrollToItem(0)
            else if(adjustment!=0)list.requestScrollToItem(current.index,(current.offset+adjustment).coerceAtLeast(0))
        }
    }
}
