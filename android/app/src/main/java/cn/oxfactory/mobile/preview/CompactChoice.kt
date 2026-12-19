package cn.oxfactory.mobile.preview

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** Keep short option labels intact when the user enlarges text. A fixed 160 dp
 * control truncates even “30 天”; move below the title if the row cannot fit. */
@Composable internal fun LabeledChoice(title:String,value:String,choices:List<Pair<String,String>>,onSelect:(String)->Unit,modifier:Modifier=Modifier) {
    val density=LocalDensity.current;val measurer=rememberTextMeasurer()
    val labelStyle=MaterialTheme.typography.labelLarge;val titleStyle=MaterialTheme.typography.titleMedium
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val labelWidth=choices.maxOfOrNull {measurer.measure(it.second,labelStyle,maxLines=1,softWrap=false).size.width}?:0
        val needed=maxOf(with(density){160.dp.roundToPx()},(labelWidth+with(density){16.dp.roundToPx()})*choices.size+with(density){6.dp.roundToPx()})
        val titleWidth=measurer.measure(title,titleStyle,maxLines=1,softWrap=false).size.width
        if(needed+titleWidth+with(density){12.dp.roundToPx()}<=constraints.maxWidth) Row(verticalAlignment=Alignment.CenterVertically) {
            Text(title,Modifier.weight(1f),style=titleStyle)
            CompactChoice(value,choices,onSelect,Modifier.width(with(density){needed.toDp()}))
        } else Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
            Text(title,style=titleStyle)
            CompactChoice(value,choices,onSelect,Modifier.fillMaxWidth())
        }
    }
}

/** Borderless, one selection at a time; sized for touch, not desktop text chips. */
@Composable fun CompactChoice(value: String, choices: List<Pair<String,String>>, onSelect: (String)->Unit, modifier: Modifier = Modifier) {
    Row(modifier.clip(RoundedCornerShape(15.dp)).background(fc.tint.copy(alpha=.65f)).padding(3.dp).selectableGroup()) {
        choices.forEach { (id,label) ->
            val selected=id==value
            val color by animateColorAsState(if(selected) fc.paper else Color.Transparent,animationSpec=tween(if(LocalReduceLoadingMotion.current)0 else 150),label="choice")
            Box(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(color)
                .selectable(selected=selected,onClick={onSelect(id)},role=Role.Tab)
                .heightIn(min=42.dp).padding(horizontal=8.dp,vertical=9.dp),contentAlignment=Alignment.Center) {
                Text(label,style=MaterialTheme.typography.labelLarge,color=if(selected) fc.accent else fc.secondary,maxLines=1,overflow=TextOverflow.Ellipsis)
            }
        }
    }
}
