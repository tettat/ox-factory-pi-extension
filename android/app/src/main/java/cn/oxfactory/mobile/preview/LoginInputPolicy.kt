package cn.oxfactory.mobile.preview

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType

// Visual masking is not an input-method password hint. Explicitly declare the
// editor type, and never ask the keyboard to correct/capitalize connection data.
internal val HubEndpointKeyboardOptions=KeyboardOptions(
    capitalization=KeyboardCapitalization.None,
    autoCorrectEnabled=false,
    keyboardType=KeyboardType.Uri,
    imeAction=ImeAction.Next,
)
internal val HubPasswordKeyboardOptions=KeyboardOptions(
    capitalization=KeyboardCapitalization.None,
    autoCorrectEnabled=false,
    keyboardType=KeyboardType.Password,
    imeAction=ImeAction.Done,
)
