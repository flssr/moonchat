package im.mondchat.dispatch.access.grpc;

import im.mondchat.common.dispatch.PushBatchRequest;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import im.mondchat.common.dispatch.Target;
import im.mondchat.dispatch.service.push.LocalPushCommand;
import im.mondchat.dispatch.service.push.LocalPushResult;
import io.grpc.Status;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

final class GrpcDispatchMapper {
    private GrpcDispatchMapper() {}

    static LocalPushCommand toCommand(PushRequest request, int maxTargets, int maxPushBytes) {
        if (request.getServerFrame().isEmpty()) {
            throw invalid("server_frame is empty");
        }
        if (request.getServerFrame().size() > maxPushBytes) {
            throw invalid("server_frame is too large");
        }
        if (request.getExpectedAccountId().isBlank()) {
            throw invalid("expected_account_id is blank");
        }
        if (request.getTargetsCount() == 0 || request.getTargetsCount() > maxTargets) {
            throw invalid("invalid target count");
        }
        Set<UUID> connectionIds = new HashSet<>();
        List<UUID> parsed = new ArrayList<>(request.getTargetsCount());
        for (Target target : request.getTargetsList()) {
            UUID connectionId;
            try {
                connectionId = UUID.fromString(target.getConnectionId());
            } catch (IllegalArgumentException e) {
                throw invalid("invalid connection_id");
            }
            if (!connectionId.toString().equalsIgnoreCase(target.getConnectionId())
                    || !connectionIds.add(connectionId)) {
                throw invalid("duplicate or invalid connection_id");
            }
            parsed.add(connectionId);
        }
        return new LocalPushCommand(
                request.getExpectedAccountId(), request.getServerFrame().toByteArray(), parsed);
    }

    static List<LocalPushCommand> toCommands(
            PushBatchRequest request,
            int maxBatchRequests,
            int maxBatchBytes,
            int maxBatchTargets,
            int maxTargets,
            int maxPushBytes) {
        if (request.getRequestsCount() == 0 || request.getRequestsCount() > maxBatchRequests) {
            throw invalid("invalid batch request count");
        }
        int bytes = 0;
        int targets = 0;
        for (PushRequest push : request.getRequestsList()) {
            bytes += push.getServerFrame().size();
            targets += push.getTargetsCount();
        }
        if (bytes > maxBatchBytes) {
            throw invalid("batch is too large");
        }
        if (targets > maxBatchTargets) {
            throw invalid("batch has too many targets");
        }
        List<LocalPushCommand> commands = new ArrayList<>(request.getRequestsCount());
        for (PushRequest push : request.getRequestsList()) {
            commands.add(toCommand(push, maxTargets, maxPushBytes));
        }
        return commands;
    }

    static PushResponse toResponse(PushRequest request, LocalPushResult result) {
        PushResponse.Builder response = PushResponse.newBuilder();
        for (int i = 0; i < result.results().size(); i++) {
            LocalPushResult.TargetResult targetResult = result.results().get(i);
            response.addResults(PushResponse.TargetResult.newBuilder()
                    .setConnectionId(request.getTargets(i).getConnectionId())
                    .setResult(
                            targetResult.outcome() == LocalPushResult.Outcome.ACCEPTED
                                    ? PushResponse.Result.ACCEPTED
                                    : PushResponse.Result.MISSING));
        }
        return response.build();
    }

    private static RuntimeException invalid(String description) {
        return Status.INVALID_ARGUMENT.withDescription(description).asRuntimeException();
    }
}
