package im.mondchat.dispatch.access.grpc;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.google.protobuf.ByteString;
import im.mondchat.common.dispatch.ConnectionStateRequest;
import im.mondchat.common.dispatch.ConnectionStateResponse;
import im.mondchat.common.dispatch.PushBatchRequest;
import im.mondchat.common.dispatch.PushBatchResponse;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import im.mondchat.common.dispatch.Target;
import im.mondchat.dispatch.service.NodeState;
import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import im.mondchat.dispatch.service.connection.ConnectionSnapshot;
import im.mondchat.dispatch.service.push.LocalPushBatchResult;
import im.mondchat.dispatch.service.push.LocalPushCommand;
import im.mondchat.dispatch.service.push.LocalPushResult;
import im.mondchat.dispatch.service.push.LocalPushService;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.grpc.stub.StreamObserver;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class DispatchGrpcEndpointTest {
    private final NodeState nodeState = mock(NodeState.class);
    private final LocalPushService localPush = mock(LocalPushService.class);
    private final ConnectionRegistry registry = mock(ConnectionRegistry.class);
    private final DispatchGrpcEndpoint endpoint =
            new DispatchGrpcEndpoint(nodeState, localPush, registry, 4, 8, 2, 16, 4);

    @Test
    @SuppressWarnings("unchecked")
    void drainingPushIsUnavailable() {
        when(nodeState.draining()).thenReturn(true);
        StreamObserver<PushResponse> observer = mock(StreamObserver.class);

        endpoint.push(request(1), observer);

        ArgumentCaptor<Throwable> error = ArgumentCaptor.forClass(Throwable.class);
        verify(observer).onError(error.capture());
        assertEquals(
                Status.Code.UNAVAILABLE,
                ((StatusRuntimeException) error.getValue()).getStatus().getCode());
        verify(localPush, never()).push(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void invalidPushIsRejectedBeforeServiceCall() {
        StreamObserver<PushResponse> observer = mock(StreamObserver.class);
        PushRequest request = request(1).toBuilder().setExpectedAccountId("").build();

        endpoint.push(request, observer);

        ArgumentCaptor<Throwable> error = ArgumentCaptor.forClass(Throwable.class);
        verify(observer).onError(error.capture());
        assertEquals(
                Status.Code.INVALID_ARGUMENT,
                ((StatusRuntimeException) error.getValue()).getStatus().getCode());
        verify(localPush, never()).push(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void mapsLocalPushResultsToTheResponse() {
        PushRequest request = request(1);
        UUID id = UUID.fromString(request.getTargets(0).getConnectionId());
        when(localPush.push(any()))
                .thenReturn(new LocalPushResult(
                        List.of(new LocalPushResult.TargetResult(id, LocalPushResult.Outcome.ACCEPTED))));
        StreamObserver<PushResponse> observer = mock(StreamObserver.class);

        endpoint.push(request, observer);

        ArgumentCaptor<LocalPushCommand> command = ArgumentCaptor.forClass(LocalPushCommand.class);
        verify(localPush).push(command.capture());
        assertEquals("42", command.getValue().expectedAccountId());
        ArgumentCaptor<PushResponse> response = ArgumentCaptor.forClass(PushResponse.class);
        verify(observer).onNext(response.capture());
        verify(observer).onCompleted();
        assertEquals(
                PushResponse.Result.ACCEPTED, response.getValue().getResults(0).getResult());
    }

    @Test
    @SuppressWarnings("unchecked")
    void batchPushAggregatesResults() {
        PushBatchRequest request = PushBatchRequest.newBuilder()
                .addRequests(request(1))
                .addRequests(request(1))
                .build();
        when(localPush.pushBatch(any())).thenReturn(new LocalPushBatchResult(3, 1));
        StreamObserver<PushBatchResponse> observer = mock(StreamObserver.class);

        endpoint.pushBatch(request, observer);

        ArgumentCaptor<List<LocalPushCommand>> commands = ArgumentCaptor.forClass(List.class);
        verify(localPush).pushBatch(commands.capture());
        assertEquals(2, commands.getValue().size());
        ArgumentCaptor<PushBatchResponse> response = ArgumentCaptor.forClass(PushBatchResponse.class);
        verify(observer).onNext(response.capture());
        verify(observer).onCompleted();
        assertEquals(3, response.getValue().getAccepted());
        assertEquals(1, response.getValue().getMissing());
    }

    @Test
    @SuppressWarnings("unchecked")
    void drainingOrInvalidBatchIsRejectedBeforeServiceCall() {
        when(nodeState.draining()).thenReturn(true);
        StreamObserver<PushBatchResponse> drainingObserver = mock(StreamObserver.class);
        endpoint.pushBatch(PushBatchRequest.newBuilder().addRequests(request(1)).build(), drainingObserver);
        assertStatus(Status.Code.UNAVAILABLE, drainingObserver);

        when(nodeState.draining()).thenReturn(false);
        StreamObserver<PushBatchResponse> invalidObserver = mock(StreamObserver.class);
        endpoint.pushBatch(PushBatchRequest.getDefaultInstance(), invalidObserver);
        assertStatus(Status.Code.INVALID_ARGUMENT, invalidObserver);
        verify(localPush, never()).pushBatch(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void stateAccountMismatchAndMalformedIdsAreNotFound() {
        UUID id = UUID.randomUUID();
        when(registry.snapshot(id, "43")).thenReturn(Optional.empty());
        StreamObserver<ConnectionStateResponse> mismatchObserver = mock(StreamObserver.class);
        endpoint.getConnectionState(
                ConnectionStateRequest.newBuilder()
                        .setConnectionId(id.toString())
                        .setExpectedAccountId("43")
                        .build(),
                mismatchObserver);
        assertStatus(Status.Code.NOT_FOUND, mismatchObserver);

        StreamObserver<ConnectionStateResponse> malformedObserver = mock(StreamObserver.class);
        endpoint.getConnectionState(
                ConnectionStateRequest.newBuilder()
                        .setConnectionId("not-a-uuid")
                        .setExpectedAccountId("42")
                        .build(),
                malformedObserver);
        assertStatus(Status.Code.NOT_FOUND, malformedObserver);
    }

    @Test
    @SuppressWarnings("unchecked")
    void stateSnapshotReturnsDiagnosticFields() {
        UUID id = UUID.randomUUID();
        when(registry.snapshot(id, "42"))
                .thenReturn(Optional.of(new ConnectionSnapshot(id, "42", "node-a", Connection.Lifecycle.READY)));
        StreamObserver<ConnectionStateResponse> observer = mock(StreamObserver.class);

        endpoint.getConnectionState(
                ConnectionStateRequest.newBuilder()
                        .setConnectionId(id.toString())
                        .setExpectedAccountId("42")
                        .build(),
                observer);

        ArgumentCaptor<ConnectionStateResponse> response = ArgumentCaptor.forClass(ConnectionStateResponse.class);
        verify(observer).onNext(response.capture());
        verify(observer).onCompleted();
        assertEquals("42", response.getValue().getAccountId());
        assertEquals("node-a", response.getValue().getNodeId());
        assertEquals("READY", response.getValue().getLifecycle());
    }

    @SuppressWarnings("unchecked")
    private static void assertStatus(Status.Code code, StreamObserver<?> observer) {
        ArgumentCaptor<Throwable> error = ArgumentCaptor.forClass(Throwable.class);
        verify(observer).onError(error.capture());
        assertEquals(
                code, ((StatusRuntimeException) error.getValue()).getStatus().getCode());
    }

    private static PushRequest request(int targets) {
        PushRequest.Builder builder = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[] {1}))
                .setExpectedAccountId("42");
        for (int i = 0; i < targets; i++) {
            builder.addTargets(
                    Target.newBuilder().setConnectionId(UUID.randomUUID().toString()));
        }
        return builder.build();
    }
}
