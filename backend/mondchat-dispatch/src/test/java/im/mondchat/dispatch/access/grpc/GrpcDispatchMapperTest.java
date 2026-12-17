package im.mondchat.dispatch.access.grpc;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.google.protobuf.ByteString;
import im.mondchat.common.dispatch.PushBatchRequest;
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
        byte[] payload = new byte[] {0, (byte) 0xff, 3};
        PushRequest request = request(ByteString.copyFrom(payload), 1);
        UUID id = UUID.fromString(request.getTargets(0).getConnectionId());

        LocalPushCommand command = GrpcDispatchMapper.toCommand(request, 4, 8);

        assertEquals("42", command.expectedAccountId());
        assertArrayEquals(payload, command.serverFrame());
        assertEquals(List.of(id), command.connectionIds());
    }

    @Test
    void rejectsEmptyAccountEmptyOversizedAndInvalidTargetCounts() {
        assertInvalid(
                Status.Code.INVALID_ARGUMENT,
                request(ByteString.copyFrom(new byte[] {1}), 1).toBuilder()
                        .setExpectedAccountId("")
                        .build());
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.EMPTY, 1));
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[9]), 1));
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[] {1}), 0));
        assertInvalid(Status.Code.INVALID_ARGUMENT, request(ByteString.copyFrom(new byte[] {1}), 5));
    }

    @Test
    void rejectsDuplicateNonCanonicalAndInvalidConnectionIds() {
        UUID first = UUID.randomUUID();
        PushRequest duplicate = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[] {1}))
                .setExpectedAccountId("42")
                .addTargets(Target.newBuilder().setConnectionId(first.toString()))
                .addTargets(Target.newBuilder().setConnectionId(first.toString().toUpperCase()))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, duplicate);

        PushRequest nonCanonical = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[] {1}))
                .setExpectedAccountId("42")
                .addTargets(Target.newBuilder().setConnectionId("1-1-1-1-1"))
                .build();
        assertInvalid(Status.Code.INVALID_ARGUMENT, nonCanonical);

        PushRequest invalid = PushRequest.newBuilder()
                .setServerFrame(ByteString.copyFrom(new byte[] {1}))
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
                .setServerFrame(ByteString.copyFrom(new byte[] {1}))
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

    @Test
    void mapsBatchRequestsInOrder() {
        PushBatchRequest batch = PushBatchRequest.newBuilder()
                .addRequests(request(ByteString.copyFrom(new byte[] {1}), 1))
                .addRequests(request(ByteString.copyFrom(new byte[] {2}), 2))
                .build();

        List<LocalPushCommand> commands = GrpcDispatchMapper.toCommands(batch, 2, 10, 4, 4, 8);

        assertEquals(2, commands.size());
        assertEquals("42", commands.get(0).expectedAccountId());
        assertEquals(1, commands.get(0).connectionIds().size());
        assertEquals(2, commands.get(1).connectionIds().size());
    }

    @Test
    void rejectsEmptyOversizedOrOverTargetBatches() {
        PushRequest first = request(ByteString.copyFrom(new byte[] {1, 2}), 1);
        PushRequest second = request(ByteString.copyFrom(new byte[] {3, 4}), 1);
        PushBatchRequest two = batch(first, second);

        assertBatchInvalid(PushBatchRequest.getDefaultInstance(), 2, 10, 4);
        assertBatchInvalid(batch(first, second, first), 2, 10, 4);
        assertBatchInvalid(two, 2, 3, 4);
        assertBatchInvalid(two, 2, 10, 1);
        assertBatchInvalid(batch(first, request(ByteString.EMPTY, 1)), 2, 10, 4);
    }

    private static PushBatchRequest batch(PushRequest... requests) {
        return PushBatchRequest.newBuilder().addAllRequests(List.of(requests)).build();
    }

    private static void assertBatchInvalid(PushBatchRequest request, int maxRequests, int maxBytes, int maxTargets) {
        StatusRuntimeException error = assertThrows(
                StatusRuntimeException.class,
                () -> GrpcDispatchMapper.toCommands(request, maxRequests, maxBytes, maxTargets, 4, 8));
        assertEquals(Status.Code.INVALID_ARGUMENT, error.getStatus().getCode());
    }

    private static PushRequest request(ByteString frame, int targets) {
        PushRequest.Builder builder =
                PushRequest.newBuilder().setServerFrame(frame).setExpectedAccountId("42");
        for (int i = 0; i < targets; i++) {
            builder.addTargets(
                    Target.newBuilder().setConnectionId(UUID.randomUUID().toString()));
        }
        return builder.build();
    }

    private static void assertInvalid(Status.Code code, PushRequest request) {
        assertInvalid(code, request, 4, 8);
    }

    private static void assertInvalid(Status.Code code, PushRequest request, int maxTargets, int maxBytes) {
        StatusRuntimeException error = assertThrows(
                StatusRuntimeException.class, () -> GrpcDispatchMapper.toCommand(request, maxTargets, maxBytes));
        assertEquals(code, error.getStatus().getCode());
    }
}
