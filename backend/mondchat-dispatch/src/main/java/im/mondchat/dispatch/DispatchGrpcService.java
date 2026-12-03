package im.mondchat.dispatch;

import im.mondchat.common.dispatch.ConnectionStateRequest;
import im.mondchat.common.dispatch.ConnectionStateResponse;
import im.mondchat.common.dispatch.DispatchGrpc;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import im.mondchat.common.dispatch.Target;
import io.grpc.Status;
import io.grpc.stub.StreamObserver;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

final class DispatchGrpcService extends DispatchGrpc.DispatchImplBase {
    private final DispatchRuntime runtime;
    private final DispatchProperties properties;

    DispatchGrpcService(DispatchRuntime runtime, DispatchProperties properties) {
        this.runtime = runtime;
        this.properties = properties;
    }

    @Override
    public void push(PushRequest request, StreamObserver<PushResponse> responseObserver) {
        if (runtime.draining()) {
            responseObserver.onError(Status.UNAVAILABLE.withDescription("node is draining").asRuntimeException());
            return;
        }
        try {
            validate(request, properties.maxTargets(), properties.maxPushBytes());
        } catch (RuntimeException e) {
            responseObserver.onError(e);
            return;
        }

        byte[] serverFrame = request.getServerFrame().toByteArray();
        List<Attempt> attempts = new ArrayList<>();
        for (Target target : request.getTargetsList()) {
            Connection connection = runtime.connection(UUID.fromString(target.getConnectionId()));
            CompletableFuture<Boolean> write = connection == null
                    ? CompletableFuture.completedFuture(false)
                    : connection.push(target.getExpectedAccountId(), serverFrame);
            attempts.add(new Attempt(target, connection, write));
        }

        boolean completed = awaitAll(attempts);
        PushResponse.Builder response = PushResponse.newBuilder();
        for (Attempt attempt : attempts) {
            boolean accepted = completed && Boolean.TRUE.equals(attempt.write().join());
            response.addResults(PushResponse.TargetResult.newBuilder()
                    .setConnectionId(attempt.target().getConnectionId())
                    .setResult(accepted ? PushResponse.Result.ACCEPTED : PushResponse.Result.MISSING));
        }
        responseObserver.onNext(response.build());
        responseObserver.onCompleted();
    }

    @Override
    public void getConnectionState(ConnectionStateRequest request, StreamObserver<ConnectionStateResponse> responseObserver) {
        UUID connectionId;
        try {
            connectionId = UUID.fromString(request.getConnectionId());
        } catch (IllegalArgumentException e) {
            responseObserver.onError(Status.NOT_FOUND.withDescription("connection not found").asRuntimeException());
            return;
        }
        Connection connection = runtime.connection(connectionId);
        if (connection == null || !request.getExpectedAccountId().equals(connection.accountId())) {
            responseObserver.onError(Status.NOT_FOUND.withDescription("connection not found").asRuntimeException());
            return;
        }
        responseObserver.onNext(ConnectionStateResponse.newBuilder()
                .setConnectionId(request.getConnectionId())
                .setAccountId(connection.accountId())
                .setNodeId(connection.nodeId())
                .setLifecycle(connection.lifecycle().name())
                .build());
        responseObserver.onCompleted();
    }

    static void validate(PushRequest request, int maxTargets, int maxPushBytes) {
        if (request.getServerFrame().isEmpty()) {
            throw Status.INVALID_ARGUMENT.withDescription("server_frame is empty").asRuntimeException();
        }
        if (request.getServerFrame().size() > maxPushBytes) {
            throw Status.INVALID_ARGUMENT.withDescription("server_frame is too large").asRuntimeException();
        }
        if (request.getTargetsCount() == 0 || request.getTargetsCount() > maxTargets) {
            throw Status.INVALID_ARGUMENT.withDescription("invalid target count").asRuntimeException();
        }
        Set<String> accounts = new HashSet<>();
        Set<UUID> connectionIds = new HashSet<>();
        for (Target target : request.getTargetsList()) {
            if (target.getExpectedAccountId().isBlank()) {
                throw Status.INVALID_ARGUMENT.withDescription("expected_account_id is blank").asRuntimeException();
            }
            if (!accounts.isEmpty() && !accounts.contains(target.getExpectedAccountId())) {
                throw Status.INVALID_ARGUMENT.withDescription("mixed accounts are not allowed").asRuntimeException();
            }
            accounts.add(target.getExpectedAccountId());
            UUID connectionId;
            try {
                connectionId = UUID.fromString(target.getConnectionId());
            } catch (IllegalArgumentException e) {
                throw Status.INVALID_ARGUMENT.withDescription("invalid connection_id").asRuntimeException();
            }
            if (!connectionId.toString().equalsIgnoreCase(target.getConnectionId()) || !connectionIds.add(connectionId)) {
                throw Status.INVALID_ARGUMENT.withDescription("duplicate or invalid connection_id").asRuntimeException();
            }
        }
    }

    private boolean awaitAll(List<Attempt> attempts) {
        CompletableFuture<?>[] writes = attempts.stream().map(Attempt::write).toArray(CompletableFuture[]::new);
        try {
            CompletableFuture.allOf(writes)
                    .get(properties.unwritableTimeout().plusSeconds(1).toMillis(), TimeUnit.MILLISECONDS);
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException e) {
            // One bounded wait for the whole RPC; slow targets must not occupy gRPC threads serially.
        }
        attempts.forEach(attempt -> {
            if (attempt.connection() != null) {
                attempt.connection().close();
            }
        });
        return false;
    }

    private record Attempt(Target target, Connection connection, CompletableFuture<Boolean> write) {
    }
}
