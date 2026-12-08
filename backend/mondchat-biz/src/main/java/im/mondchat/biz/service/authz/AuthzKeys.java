package im.mondchat.biz.service.authz;

/** 鉴权与授权正向缓存的 Redis key 唯一构造点；DM pair 严格按数值升序。 */
public final class AuthzKeys {

    private static final String PREFIX = "mondchat:authz:v1:";

    private AuthzKeys() {
    }

    public static String accountActive(long accountId) {
        return PREFIX + "account:" + accountId + ":active";
    }

    public static String dm(long one, long another) {
        long min = Math.min(one, another);
        long max = Math.max(one, another);
        return PREFIX + "dm:" + min + ":" + max;
    }

    public static String room(long roomId, long accountId) {
        return PREFIX + "room:" + roomId + ":" + accountId;
    }
}
