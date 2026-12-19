package cn.oxfactory.mobile.preview

import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import org.junit.Assert.*
import org.junit.Test

class LoginInputPolicyTest {
    @Test fun endpointIsUriWithoutCorrectionOrCapitalization(){
        assertEquals(KeyboardType.Uri,HubEndpointKeyboardOptions.keyboardType)
        assertEquals(false,HubEndpointKeyboardOptions.autoCorrectEnabled)
        assertEquals(KeyboardCapitalization.None,HubEndpointKeyboardOptions.capitalization)
        assertEquals(ImeAction.Next,HubEndpointKeyboardOptions.imeAction)
    }
    @Test fun pairingPasswordUsesRealPasswordEditorHint(){
        assertEquals(KeyboardType.Password,HubPasswordKeyboardOptions.keyboardType)
        assertEquals(false,HubPasswordKeyboardOptions.autoCorrectEnabled)
        assertEquals(KeyboardCapitalization.None,HubPasswordKeyboardOptions.capitalization)
        assertEquals(ImeAction.Done,HubPasswordKeyboardOptions.imeAction)
    }
}
