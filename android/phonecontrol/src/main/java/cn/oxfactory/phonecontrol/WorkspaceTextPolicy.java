package cn.oxfactory.phonecontrol;

import java.io.IOException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Literal text only. This policy does not touch Android or the default IME. */
final class WorkspaceTextPolicy {
    static final int MAX_INSERT = 500;
    private static final int MAX_FIELD = 8192;
    private static final Pattern WINDOW = Pattern.compile("(?m)^\\s*Window #\\d+ Window\\{[^\\n]+\\}:\\s*$");
    private static final Pattern DISPLAY = Pattern.compile("(?m)^\\s*mDisplayId=(\\d+)\\b");
    private static final Pattern PACKAGE = Pattern.compile("(?m)^\\s*mOwnerUid=[^\\n]*?\\bpackage=([^\\s]+)");
    private static final Pattern ATTRIBUTES = Pattern.compile("(?m)^[\\t ]*mAttrs=\\{(.*?)\\}(?=[\\t ]*\\r?\\n[\\t ]*Requested\\b)", Pattern.DOTALL);
    private static final Pattern FLAGS = Pattern.compile("(?m)(?:^|\\s)fl=([^\\r\\n}]+)");
    private static final Pattern FLAG_SECURE = Pattern.compile("\\b(?:FLAG_)?SECURE\\b");

    private WorkspaceTextPolicy() {}

    static boolean validInput(String text) {
        if (text == null || text.isEmpty() || text.length() > MAX_INSERT || !wellFormed(text)) return false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if ((c < 0x20 && c != '\n') || (c >= 0x7f && c <= 0x9f)) return false;
        }
        return true;
    }

    private static boolean wellFormed(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (++i == value.length() || !Character.isLowSurrogate(value.charAt(i))) return false;
            } else if (Character.isLowSurrogate(c)) return false;
        }
        return true;
    }

    private static boolean boundary(String s, int i) {
        return i >= 0 && i <= s.length() && (i == s.length() || !Character.isLowSurrogate(s.charAt(i)));
    }

    record Edit(String value, int cursor) {}

    static Edit plan(String existing, int start, int end, String inserted, boolean multiline, int maxLength)
            throws IOException {
        if (!validInput(inserted)) throw new IOException("TEXT_ENCODING_UNSUPPORTED");
        if (!multiline && inserted.indexOf('\n') >= 0) throw new IOException("TEXT_MULTILINE_UNSUPPORTED");
        // Some standard empty fields expose no selection until their first edit.
        if (existing.isEmpty() && start == -1 && end == -1) { start = 0; end = 0; }
        if (existing.length() > MAX_FIELD || !wellFormed(existing)
                || !boundary(existing, start) || !boundary(existing, end)) {
            throw new IOException("TEXT_SELECTION_UNAVAILABLE");
        }
        int lo = Math.min(start, end), hi = Math.max(start, end);
        int length = existing.length() - (hi - lo) + inserted.length();
        if (length > MAX_FIELD || (maxLength >= 0 && length > maxLength)) {
            throw new IOException("TEXT_FIELD_LIMIT");
        }
        return new Edit(existing.substring(0, lo) + inserted + existing.substring(hi), lo + inserted.length());
    }

    /**
     * Accept only a recognized WMS dump with a window for the authorized package
     * and no secure window on that work display. Never inspect window text in the
     * accessibility tree until this check passes. Unknown OEM formats fail closed.
     * The caller must also verify the display/owner, current activity and actual
     * focused accessibility node. Dump metadata is not returned or logged.
     */
    static void requireOrdinaryWindow(String dump, int displayId, String pkg) throws IOException {
        if (displayId <= 0) throw new IOException("TEXT_WINDOW_UNVERIFIED");
        Matcher windows = WINDOW.matcher(dump);
        int start = -1;
        boolean appWindow = false;
        while (windows.find()) {
            if (start >= 0) appWindow |= inspect(dump.substring(start, windows.start()), displayId, pkg);
            start = windows.end();
        }
        if (start >= 0) appWindow |= inspect(dump.substring(start), displayId, pkg);
        if (!appWindow) throw new IOException("TEXT_WINDOW_UNVERIFIED");
    }

    private static boolean inspect(String entry, int requested, String pkg) throws IOException {
        Matcher display = DISPLAY.matcher(entry);
        if (!display.find()) throw new IOException("TEXT_WINDOW_UNVERIFIED");
        if (!display.group(1).equals(String.valueOf(requested))) return false;
        Matcher attrs = ATTRIBUTES.matcher(entry);
        Matcher owner = PACKAGE.matcher(entry);
        if (!attrs.find() || !owner.find()) throw new IOException("TEXT_WINDOW_UNVERIFIED");
        Matcher flags = FLAGS.matcher(attrs.group(1));
        if (flags.find()) {
            String value = flags.group(1);
            if (FLAG_SECURE.matcher(value).find()) throw new IOException("TEXT_FIELD_PROTECTED");
            // Do not guess at an OEM/unknown numeric flag representation.
            if (value.matches(".*\\b(?:0[xX][0-9A-Fa-f]+|[0-9]+)\\b.*")) throw new IOException("TEXT_WINDOW_UNVERIFIED");
        }
        return owner.group(1).equals(pkg);
    }
}
