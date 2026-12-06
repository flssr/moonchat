package im.mondchat.dispatch.service.connection;

import java.util.UUID;

public record ConnectionSnapshot(UUID connectionId, String accountId, String nodeId, Connection.Lifecycle lifecycle) {
}
