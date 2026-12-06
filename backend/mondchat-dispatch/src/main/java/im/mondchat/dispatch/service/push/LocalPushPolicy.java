package im.mondchat.dispatch.service.push;

import java.time.Duration;

public record LocalPushPolicy(Duration waitTimeout) {
}
