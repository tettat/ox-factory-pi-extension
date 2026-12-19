package cn.oxfactory.phonecontrol;

/** Capability gates, not permission grants. Never weaken isolation on old Android. */
public final class WorkspacePolicy {
    private WorkspacePolicy() {}
    public static String unavailable(int sdk, boolean trustedDisplayPermission) {
        if (sdk < 34) return "WORKSPACE_REQUIRES_ANDROID_14";
        if (!trustedDisplayPermission) return "TRUSTED_DISPLAY_NOT_GRANTED";
        return "";
    }
    // AOSP DisplayManager flags. No mirror, secure capture, always-unlocked or device group.
    public static final int REQUEST_FLAGS = (1 << 0) | (1 << 3) | (1 << 6) | (1 << 8)
        | (1 << 10) | (1 << 14) | (1 << 16);
    // AOSP Display flags use different bit positions from DisplayManager.
    public static final int REQUIRED_DISPLAY_FLAGS = (1 << 7) | (1 << 11) | (1 << 12);
    public static boolean isolated(int displayId, int flags) {
        return displayId > 0 && (flags & REQUIRED_DISPLAY_FLAGS) == REQUIRED_DISPLAY_FLAGS;
    }
    // The host alone creates "local"; it cannot come from remote tool arguments.
    public static boolean mayAccess(String owner, String requester) {
        return owner.equals(requester) || "local".equals(requester);
    }
}
