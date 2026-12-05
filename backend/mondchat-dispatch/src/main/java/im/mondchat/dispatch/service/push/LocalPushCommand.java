package im.mondchat.dispatch.service.push;

import java.util.List;
import java.util.UUID;

public record LocalPushCommand(String expectedAccountId, byte[] serverFrame, List<UUID> connectionIds) {
    public LocalPushCommand {
        connectionIds = List.copyOf(connectionIds);
    }
}
