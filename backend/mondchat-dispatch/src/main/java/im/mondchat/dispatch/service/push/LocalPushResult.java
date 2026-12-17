package im.mondchat.dispatch.service.push;

import java.util.List;
import java.util.UUID;

public record LocalPushResult(List<TargetResult> results) {
    public enum Outcome {
        ACCEPTED,
        MISSING
    }

    public record TargetResult(UUID connectionId, Outcome outcome) {}

    public LocalPushResult {
        results = List.copyOf(results);
    }
}
