package cn.oxfactory.mobile.preview

import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceCalendarLabelTest {
    @Test fun translatesOnlyTheObservedOemResourceKey() {
        assertEquals("小米日历", deviceCalendarLabel("calendar_displayname_xiaomi"))
        assertEquals("工作", deviceCalendarLabel("工作"))
        assertEquals("My calendar", deviceCalendarLabel("My calendar"))
        assertEquals("calendar_displayname_custom", deviceCalendarLabel("calendar_displayname_custom"))
    }
    @Test fun emptyNameHasAShortFallback() {
        assertEquals("日历", deviceCalendarLabel(""))
    }
}
