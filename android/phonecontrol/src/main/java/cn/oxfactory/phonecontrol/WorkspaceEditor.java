package cn.oxfactory.phonecontrol;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.content.Context;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.annotation.TargetApi;
import java.io.IOException;
import java.util.List;

/** Exact text into the focused editor of an already authorized virtual display.
 * No keyboard switch, key synthesis, clipboard, or exposed accessibility tree.
 * Android may refuse this session or an individual editor; never fall back to
 * the main display or resend after a possibly delivered action. */
@TargetApi(34)
final class WorkspaceEditor {
    // Android 14+: don't classify as an accessibility tool that can see sensitive nodes.
    private static final int NOT_ACCESSIBILITY_TOOL = 0x4;
    @FunctionalInterface interface Guard { void check() throws Exception; }

    private WorkspaceEditor() {}

    static void insert(ShellPlatform platform, int display, String pkg, String value,
                       Guard beforeWrite, Guard dispatch) throws Exception {
        platform.requireOrdinaryEditorWindow(display, pkg);
        try (Session session = new Session(platform.context, pkg)) {
            AccessibilityNodeInfo target = session.focused(display, pkg);
            Snapshot old = Snapshot.from(target);
            WorkspaceTextPolicy.Edit edit = WorkspaceTextPolicy.plan(old.text, old.start, old.end, value,
                    target.isMultiLine(), target.getMaxTextLength());
            if (edit.cursor() != edit.value().length() && !canSetSelection(target)) {
                throw new IOException("TEXT_SELECTION_UNAVAILABLE");
            }

            beforeWrite.check();
            platform.requireOrdinaryEditorWindow(display, pkg);
            AccessibilityNodeInfo current = session.focused(display, pkg);
            if (!current.equals(target) || !old.equals(Snapshot.from(current))) {
                throw new IOException("TEXT_FOCUS_CHANGED");
            }
            // Commit once. Before this line a failure definitely is not a text write.
            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, edit.value());
            dispatch.check();
            if (!current.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                throw new IOException("TEXT_EFFECT_UNCONFIRMED");
            }

            Snapshot actual = awaitValue(current, edit.value(), pkg);
            if (actual.start != edit.cursor() || actual.end != edit.cursor()) {
                // Preserve the caret at the insertion point, not after unrelated existing text.
                if (!canSetSelection(current)) throw new IOException("TEXT_CURSOR_UNCONFIRMED");
                beforeWrite.check();
                platform.requireOrdinaryEditorWindow(display, pkg);
                AccessibilityNodeInfo stillFocused = session.focused(display, pkg);
                if (!stillFocused.equals(target) || !actual.equals(Snapshot.from(stillFocused))) {
                    throw new IOException("TEXT_CURSOR_UNCONFIRMED");
                }
                Bundle selection = new Bundle();
                selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, edit.cursor());
                selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, edit.cursor());
                if (!stillFocused.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selection)) {
                    throw new IOException("TEXT_CURSOR_UNCONFIRMED");
                }
                Snapshot updated = awaitValue(stillFocused, edit.value(), pkg);
                if (updated.start != edit.cursor() || updated.end != edit.cursor()) {
                    throw new IOException("TEXT_CURSOR_UNCONFIRMED");
                }
            }
        }
    }

    private static Snapshot awaitValue(AccessibilityNodeInfo node, String expected, String pkg) throws IOException {
        for (int i = 0; i < 3; i++) {
            if (node.refresh() && optedIn(node, pkg)) {
                Snapshot now = Snapshot.from(node);
                if (expected.equals(now.text)) return now;
            }
            if (i < 2) SystemClock.sleep(45);
        }
        throw new IOException("TEXT_EFFECT_UNCONFIRMED");
    }

    private static boolean optedIn(AccessibilityNodeInfo n, String pkg) {
        return n != null && pkg.contentEquals(n.getPackageName() == null ? "" : n.getPackageName())
                && n.isFocused() && n.isVisibleToUser() && n.isEnabled() && n.isEditable()
                && !n.isPassword() && !n.isAccessibilityDataSensitive();
    }

    private static boolean canSetSelection(AccessibilityNodeInfo n) {
        return n.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_SELECTION);
    }

    private record Snapshot(String text, int start, int end) {
        static Snapshot from(AccessibilityNodeInfo node) {
            CharSequence content = node.getText();
            return new Snapshot(content == null || node.isShowingHintText() ? "" : content.toString(),
                    node.getTextSelectionStart(), node.getTextSelectionEnd());
        }
    }

    private static final class Session implements AutoCloseable {
        private final UiAutomation automation;
        private final java.lang.reflect.Method disconnect;

        Session(Context context, String pkg) throws IOException {
            UiAutomation local = null;
            java.lang.reflect.Method exit = null;
            try {
                // Use only the framework connection the already-authorized shell UID can access.
                // A concurrent automation session or an OEM denial must remain a denial.
                Class<?> interfaceType = Class.forName("android.app.IUiAutomationConnection");
                Object connection = Class.forName("android.app.UiAutomationConnection").getDeclaredConstructor().newInstance();
                local = UiAutomation.class.getConstructor(Context.class, interfaceType).newInstance(context, connection);
                exit = UiAutomation.class.getMethod("disconnect");
                UiAutomation.class.getMethod("connect", int.class)
                        .invoke(local, UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES | NOT_ACCESSIBILITY_TOOL);
                AccessibilityServiceInfo info = local.getServiceInfo();
                if (info == null || info.isAccessibilityTool()) throw new IOException("TEXT_EDITOR_UNAVAILABLE");
                info.flags = AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
                info.packageNames = new String[]{pkg};
                info.eventTypes = 0; // no event subscription; query only the selected display below.
                local.setServiceInfo(info);
            } catch (Exception | LinkageError denied) {
                disconnect(local, exit);
                if (BuildConfig.DEBUG) android.util.Log.w("OxPhoneControl",
                        "Workspace editor unavailable: " + (denied.getCause() == null ? denied : denied.getCause()).getClass().getSimpleName());
                throw new IOException("TEXT_EDITOR_UNAVAILABLE");
            }
            automation = local;
            disconnect = exit;
        }

        AccessibilityNodeInfo focused(int display, String pkg) throws IOException {
            if (display <= 0) throw new IOException("TEXT_WINDOW_UNVERIFIED");
            automation.clearCache();
            List<AccessibilityWindowInfo> windows = automation.getWindowsOnAllDisplays().get(display);
            AccessibilityWindowInfo focused = null;
            if (windows != null) for (AccessibilityWindowInfo window : windows) {
                if (window.getDisplayId() != display || !window.isFocused()) continue;
                if (focused != null || window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) {
                    throw new IOException("TEXT_NOT_FOCUSED");
                }
                focused = window;
            }
            if (focused == null) throw new IOException("TEXT_NOT_FOCUSED");
            AccessibilityNodeInfo root = focused.getRoot(0);
            if (root == null || !pkg.contentEquals(root.getPackageName() == null ? "" : root.getPackageName())) {
                throw new IOException("TEXT_FOCUS_CHANGED");
            }
            AccessibilityNodeInfo node = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (node != null && node.getWindowId() == focused.getId() && (node.isPassword() || node.isAccessibilityDataSensitive())) {
                throw new IOException("TEXT_FIELD_PROTECTED");
            }
            if (!optedIn(node, pkg) || node.getWindowId() != focused.getId()
                    || !node.getActionList().contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_TEXT)) {
                throw new IOException("TEXT_NOT_FOCUSED");
            }
            return node;
        }

        private static void disconnect(UiAutomation client, java.lang.reflect.Method method) {
            if (client != null && method != null) try { method.invoke(client); }
            catch (ReflectiveOperationException | RuntimeException ignored) { /* no other session is ours to clear */ }
        }

        @Override public void close() { disconnect(automation, disconnect); }
    }
}
