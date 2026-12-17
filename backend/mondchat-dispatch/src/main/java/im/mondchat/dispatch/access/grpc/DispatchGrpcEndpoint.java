package im.mondchat.dispatch.access.grpc;

import im.mondchat.common.dispatch.ConnectionStateRequest;
import im.mondchat.common.dispatch.ConnectionStateResponse;
import im.mondchat.common.dispatch.DispatchGrpc;
import im.mondchat.common.dispatch.PushBatchRequest;
import im.mondchat.common.dispatch.PushBatchResponse;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import im.mondchat.dispatch.service.NodeState;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import im.mondchat.dispatch.service.connection.ConnectionSnapshot;
import im.mondchat.dispatch.service.push.LocalPushBatchResult;
import im.mondchat.dispatch.service.push.LocalPushCommand;
import im.mondchat.dispatch.service.push.LocalPushResult;
import im.mondchat.dispatch.service.push.LocalPushService;
import io.grpc.Status;
import io.grpc.stub.StreamObserver;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public final class DispatchGrpcEndpoint extends DispatchGrpc.DispatchImplBase {
    private final NodeState nodeState;
    private final LocalPushService localPush;
    private final ConnectionRegistry registry;
    private final int maxTargets;
    private final int maxPushBytes;
    private final int maxBatchRequests;
    private final int maxBatchBytes;
    private final int maxBatchTargets;

    public DispatchGrpcEndpoint(
            NodeState nodeState,
            LocalPushService localPush,
            ConnectionRegistry registry,
            int maxTargets,
            int maxPushBytes,
            int maxBatchRequests,
            int maxBatchBytes,
            int maxBatchTargets) {
        this.nodeState = nodeState;
        this.localPush = localPush;
        this.registry = registry;
        this.maxTargets = maxTargets;
        this.maxPushBytes = maxPushBytes;
        this.maxBatchRequests = maxBatchRequests;
        this.maxBatchBytes = maxBatchBytes;
        this.maxBatchTargets = maxBatchTargets;
    }

    @Override
    public void push(PushRequest request, StreamObserver<PushResponse> responseObserver) {
        if (nodeState.draining()) {
            responseObserver.onError(
                    Status.UNAVAILABLE.withDescription("node is draining").asRuntimeException());
            return;
        }
        LocalPushCommand command;
        try {
            command = GrpcDispatchMapper.toCommand(request, maxTargets, maxPushBytes);
        } catch (RuntimeException e) {
            responseObserver.onError(e);
            return;
        }
        LocalPushResult result = localPush.push(command);
        responseObserver.onNext(GrpcDispatchMapper.toResponse(request, result));
        responseObserver.onCompleted();
    }

    @Override
    public void pushBatch(PushBatchRequest request, StreamObserver<PushBatchResponse> responseObserver) {
        if (nodeState.draining()) {
            responseObserver.onError(
                    Status.UNAVAILABLE.withDescription("node is draining").asRuntimeException());
            return;
        }
        List<LocalPushCommand> commands;
        try {
            commands = GrpcDispatchMapper.toCommands(
                    request, maxBatchRequests, maxBatchBytes, maxBatchTargets, maxTargets, maxPushBytes);
        } catch (RuntimeException e) {
            responseObserver.onError(e);
            return;
        }
        LocalPushBatchResult result = localPush.pushBatch(commands);
        responseObserver.onNext(PushBatchResponse.newBuilder()
                .setAccepted(result.accepted())
                .setMissing(result.missing())
                .build());
        responseObserver.onCompleted();
    }

    @Override
    public void getConnectionState(
            ConnectionStateRequest request, StreamObserver<ConnectionStateResponse> responseObserver) {
        Optional<ConnectionSnapshot> snapshot;
        try {
            snapshot = registry.snapshot(UUID.fromString(request.getConnectionId()), request.getExpectedAccountId());
        } catch (IllegalArgumentException e) {
            snapshot = Optional.empty();
        }
        if (snapshot.isEmpty()) {
            responseObserver.onError(
                    Status.NOT_FOUND.withDescription("connection not found").asRuntimeException());
            return;
        }
        ConnectionSnapshot state = snapshot.get();
        responseObserver.onNext(ConnectionStateResponse.newBuilder()
                .setConnectionId(request.getConnectionId())
                .setAccountId(state.accountId())
                .setNodeId(state.nodeId())
                .setLifecycle(state.lifecycle().name())
                .build());
        responseObserver.onCompleted();
    }
}
