package im.mondchat.dispatch;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.google.protobuf.ByteString;
import im.mondchat.common.dispatch.ConnectionStateRequest;
import im.mondchat.common.dispatch.ConnectionStateResponse;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import im.mondchat.common.dispatch.Target;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.grpc.stub.StreamObserver;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class DispatchGrpcServiceTest {
    @Test
    void serverFrameStaysOpaque() {
        PushRequest request = request(ByteString.copyFrom(new byte[]{0, (byte) 0xff, 3}), 1);
        assertDoesNotThrow(() -> DispatchGrpcService.validate(request, 4, 8));
    }

    @Test
    void rejectsEmptyOversizedAndInvalidTargets() {
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.EMPTY, 1), 4, 8);
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[9]), 1), 4, 8);
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[]{1}), 0), 4, 8);
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[]{1}), 5), 4, 8);
    }

    @Test
    void rejectsMixedAccountsAndDuplicateIds() {
        UUID first = UUID.randomUUID();
        PushRequest mixed = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .addTargets(Target.newBuilder().setConnectionId(first.toString()).setExpectedAccountId("42"))
                .addTargets(Target.newBuilder().setConnectionId(UUID.randomUUID().toString()).setExpectedAccountId("43"))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, mixed, 4, 8);

        PushRequest duplicate = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .addTargets(Target.newBuilder().setConnectionId(first.toString()).setExpectedAccountId("42"))
                .addTargets(Target.newBuilder().setConnectionId(first.toString().toUpperCase()).setExpectedAccountId("42"))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, duplicate, 4, 8);
    }

    @Test
    void acceptsMultipleTargetsForTheSameAccount() {
        UUID first = UUID.randomUUID();
        PushRequest request = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .addTargets(Target.newBuilder().setConnectionId(first.toString()).setExpectedAccountId("42"))
                .addTargets(Target.newBuilder().setConnectionId(UUID.randomUUID().toString()).setExpectedAccountId("42"))
                .build();
        assertDoesNotThrow(() -> DispatchGrpcService.validate(request, 4, 8));
    }

    @Test
    @SuppressWarnings("unchecked")
    void drainingPushIsUnavailableAndStateAccountMismatchIsNotFound() {
        DispatchRuntime runtime = mock(DispatchRuntime.class);
        DispatchGrpcService service = new DispatchGrpcService(runtime, DispatchTestSupport.properties());
        StreamObserver<PushResponse> pushObserver = mock(StreamObserver.class);
        when(runtime.draining()).thenReturn(true);
        service.push(request(ByteString.copyFrom(new byte[]{1}), 1), pushObserver);
        ArgumentCaptor<Throwable> pushError = ArgumentCaptor.forClass(Throwable.class);
        verify(pushObserver).onError(pushError.capture());
        assertEquals(Status.Code.UNAVAILABLE, ((StatusRuntimeException) pushError.getValue()).getStatus().getCode());

        UUID id = UUID.randomUUID();
        Connection connection = mock(Connection.class);
        when(runtime.connection(id)).thenReturn(connection);
        when(connection.accountId()).thenReturn("42");
        StreamObserver<ConnectionStateResponse> stateObserver = mock(StreamObserver.class);
        service.getConnectionState(ConnectionStateRequest.newBuilder()
                .setConnectionId(id.toString()).setExpectedAccountId("43").build(), stateObserver);
        ArgumentCaptor<Throwable> stateError = ArgumentCaptor.forClass(Throwable.class);
        verify(stateObserver).onError(stateError.capture());
        assertEquals(Status.Code.NOT_FOUND, ((StatusRuntimeException) stateError.getValue()).getStatus().getCode());
    }

    private static PushRequest request(ByteString frame, int targets) {
        PushRequest.Builder builder = PushRequest.newBuilder().setServerFrame(frame);
        for (int i = 0; i < targets; i++) {
            builder.addTargets(Target.newBuilder()
                    .setConnectionId(UUID.randomUUID().toString())
                    .setExpectedAccountId("42"));
        }
        return builder.build();
    }

    private static void assertInvalid(Status.Code code, PushRequest request, int maxTargets, int maxBytes) {
        StatusRuntimeException error = assertThrows(StatusRuntimeException.class,
                () -> DispatchGrpcService.validate(request, maxTargets, maxBytes));
        assertEquals(code, error.getStatus().getCode());
    }
}
