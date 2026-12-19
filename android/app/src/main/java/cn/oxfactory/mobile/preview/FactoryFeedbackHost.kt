package cn.oxfactory.mobile.preview

import androidx.compose.foundation.layout.*
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable internal fun FactoryFeedbackHost(state:SnackbarHostState,withoutBottomBar:Boolean) {
    SnackbarHost(state,if(withoutBottomBar)Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom)).imePadding() else Modifier)
}
