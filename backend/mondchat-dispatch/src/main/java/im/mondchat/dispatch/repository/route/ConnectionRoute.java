package im.mondchat.dispatch.repository.route;

import java.util.UUID;

public record ConnectionRoute(UUID connectionId, String accountId, String nodeId, String grpcTarget) {
}
