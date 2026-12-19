package cn.oxfactory.mobile.preview

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Fit the decorative headline, not the user's global font scale. Ordinary
 * labels/metrics retain their requested size and reflow instead of shrinking. */
@Composable internal fun MetricHeadline(text:String,color:Color,style:TextStyle,modifier:Modifier=Modifier) {
    val measurer=rememberTextMeasurer();val density=LocalDensity.current
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val width=constraints.maxWidth
        val fitted=remember(text,width,style,density) {
            var size=style.fontSize.value
            while(size>24f&&measurer.measure(text,style.copy(fontSize=size.sp),maxLines=1,softWrap=false).size.width>width)size-=1f
            style.copy(fontSize=size.sp,lineHeight=(size*1.2f).sp)
        }
        Text(text,color=color,style=fitted,maxLines=1,softWrap=false)
    }
}

/** Equal-width columns only when every full label/value fits. At large font
 * sizes switch to rows (or label-above-value) rather than clip a last column. */
@Composable internal fun AdaptiveMetrics(metrics:List<Pair<String,String>>,valueColor:Color,labelColor:Color,
    valueStyle:TextStyle,labelStyle:TextStyle,modifier:Modifier=Modifier) {
    val measurer=rememberTextMeasurer();val density=LocalDensity.current
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val gap=with(density){12.dp.roundToPx()}
        val widths=remember(metrics,valueStyle,labelStyle,density) {
            metrics.map {(label,value)->
                measurer.measure(label,labelStyle,maxLines=1,softWrap=false).size.width to
                    measurer.measure(value,valueStyle,maxLines=1,softWrap=false).size.width
            }
        }
        val width=constraints.maxWidth
        val columnWidth=(width-gap*(metrics.size-1).coerceAtLeast(0))/metrics.size.coerceAtLeast(1)
        if(widths.all {maxOf(it.first,it.second)<=columnWidth}) {
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(12.dp)) {
                metrics.forEach {(label,value)->Column(Modifier.weight(1f)) {
                    Text(value,color=valueColor,style=valueStyle,maxLines=1,softWrap=false)
                    Text(label,color=labelColor,style=labelStyle)
                }}
            }
        } else Column(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(12.dp)) {
            metrics.forEachIndexed {i,(label,value)->
                if(widths[i].first+widths[i].second+gap<=width) Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
                    Text(label,color=labelColor,style=labelStyle)
                    Text(value,color=valueColor,style=valueStyle,maxLines=1,softWrap=false)
                } else Column {
                    Text(label,color=labelColor,style=labelStyle)
                    Text(value,color=valueColor,style=valueStyle)
                }
            }
        }
    }
}
