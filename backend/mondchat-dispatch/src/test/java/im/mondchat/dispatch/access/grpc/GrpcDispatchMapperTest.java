package im.mondchat.dispatch.access.grpc;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.google.protobuf.ByteString;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import im.mondchat.common.dispatch.Target;
import im.mondchat.dispatch.service.push.LocalPushCommand;
import im.mondchat.dispatch.service.push.LocalPushResult;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class GrpcDispatchMapperTest {
    @Test
    void mapsRequestLevelAccountAndOpaquePayload() {
        byte[] payload = new byte[]{0, (byte) 0xff, 3};
        PushRequest request = request(ByteString.copyFrom(payload), 1);
        UUID id = UUID.fromString(request.getTargets(0).getConnectionId());

        LocalPushCommand command = GrpcDispatchMapper.toCommand(request, 4, 8);

        assertEquals("42", command.expectedAccountId());
        assertArrayEquals(payload, command.serverFrame());
        assertEquals(List.of(id), command.connectionIds());
    }

    @Test
    void rejectsEmptyAccountEmptyOversizedAndInvalidTargetCounts() {
        assertInvalid(Status.Code.INVALID_ARGUMENT,
                request(ByteString.copyFrom(new byte[]{1}), 1).toBuilder().setExpectedAccountId("").build());
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.EMPTY, 1));
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[9]), 1));
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[]{1}), 0));
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[]{1}), 5));
    }

    @Test
    void rejectsDuplicateNonCanonicalAndInvalidConnectionIds() {
        UUID first = UUID.randomUUID();
        PushRequest duplicate = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .setExpectedAccountId("42")
                .addTargets(Target.newBuilder().setConnectionId(first.toString()))
                .addTargets(Target.newBuilder().setConnectionId(first.toString().toUpperCase()))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, duplicate);

        PushRequest nonCanonical = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .setExpectedAccountId("42")
                .addTargets(Target.newBuilder().setConnectionId("1-1-1-1-1"))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, nonCanonical);

        PushRequest invalid = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .setExpectedAccountId("42")
                .addTargets(Target.newBuilder().setConnectionId("not-a-uuid"))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, invalid);
    }

    @Test
    void mapsResultsInRequestOrderUsingOriginalIdStrings() {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        PushRequest request = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[]{1}))
                .setExpectedAccountId("42")
                .addTargets(Target.newBuilder().setConnectionId(first.toString().toUpperCase()))
                .addTargets(Target.newBuilder().setConnectionId(second.toString()))
                .build();
        LocalPushResult result = new LocalPushResult(List.of(
                new LocalPushResult.TargetResult(first, LocalPushResult.Outcome.ACCEPTED),
                new LocalPushResult.TargetResult(second, LocalPushResult.Outcome.MISSING)));

        PushResponse response = GrpcDispatchMapper.toResponse(request, result);

        assertEquals(first.toString().toUpperCase(), response.getResults(0).getConnectionId());
        assertEquals(PushResponse.Result.ACCEPTED, response.getResults(0).getResult());
        assertEquals(second.toString(), response.getResults(1).getConnectionId());
        assertEquals(PushResponse.Result.MISSING, response.getResults(1).getResult());
    }

    private static PushRequest request(ByteString frame, int targets) {
        PushRequest.Builder builder = PushRequest.newBuilder()
                .setServerFrame(frame)
                .setExpectedAccountId("42");
        for (int i = 0; i < targets; i++) {
            builder.addTargets(Target.newBuilder().setConnectionId(UUID.randomUUID().toString()));
        }
        return builder.build();
    }

    private static void assertInvalid(Status.Code code, PushRequest request) {
        assertInvalid(code, request, 4, 8);
    }

    private static void assertInvalid(Status.Code code, PushRequest request, int maxTargets, int maxBytes) {
        StatusRuntimeException error = assertThrows(StatusRuntimeException.class,
                () -> GrpcDispatchMapper.toCommand(request, maxTargets, maxBytes));
        assertEquals(code, error.getStatus().getCode());
    }
}
