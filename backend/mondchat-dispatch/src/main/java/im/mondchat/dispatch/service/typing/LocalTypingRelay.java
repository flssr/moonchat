package im.mondchat.dispatch.service.typing;

import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;

/** 只在本节点转发瞬时输入状态；不持久化、不跨节点、不重试。 */
public final class LocalTypingRelay {
    private final ConnectionRegistry registry;

    public LocalTypingRelay(ConnectionRegistry registry) {
        this.registry = registry;
    }

    public void relay(String peerAccountId, byte[] serverFrame) {
        for (Connection connection : registry.byAccount(peerAccountId)) {
            connection.pushEphemeral(peerAccountId, serverFrame);
        }
    }
}
