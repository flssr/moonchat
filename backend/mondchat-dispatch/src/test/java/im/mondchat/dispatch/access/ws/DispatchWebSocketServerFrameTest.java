package im.mondchat.dispatch.access.ws;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import im.mondchat.common.ws.Authenticate;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.Heartbeat;
import im.mondchat.common.ws.ServerFrame;
import im.mondchat.common.ws.TypingSignal;
import im.mondchat.dispatch.DispatchTestSupport;
import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionFactory;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import im.mondchat.dispatch.service.typing.LocalTypingRelay;
import io.netty.buffer.Unpooled;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class DispatchWebSocketServerFrameTest {
    private final ConnectionFactory factory = mock(ConnectionFactory.class);
    private final LocalTypingRelay typingRelay = mock(LocalTypingRelay.class);
    private final DispatchWebSocketServer server = new DispatchWebSocketServer(
            "127.0.0.1",
            19610,
            1024,
            32,
            128,
            Duration.ofSeconds(1),
            factory,
            mock(ConnectionRegistry.class),
            typingRelay);

    @Test
    void malformedLengthPrefixClosesTheConnection() {
        Connection connection = mock(Connection.class);
        BinaryWebSocketFrame frame = frame(new byte[] {5, 1});
        try {
            server.onFrame(connection, frame);
        } finally {
            ReferenceCountUtil.release(frame);
        }

        verify(connection).close();
        verifyNoInteractions(factory);
    }

    @Test
    void mapsAuthenticateAndHeartbeatToTheConnectionStateMachine() {
        Connection connection = mock(Connection.class);
        BinaryWebSocketFrame authenticate = frame(DispatchTestSupport.frame(ClientFrame.newBuilder()
                .setAuthenticate(Authenticate.newBuilder().setJwt("jwt"))
                .build()));
        try {
            server.onFrame(connection, authenticate);
        } finally {
            ReferenceCountUtil.release(authenticate);
        }
        verify(connection).authenticate("jwt");

        BinaryWebSocketFrame heartbeat = frame(DispatchTestSupport.frame(
                ClientFrame.newBuilder().setHeartbeat(Heartbeat.newBuilder()).build()));
        try {
            server.onFrame(connection, heartbeat);
        } finally {
            ReferenceCountUtil.release(heartbeat);
        }
        verify(connection).heartbeat();
    }

    @Test
    void typingSignalIsRelayedToThePeerAsAnEphemeralServerFrame() throws Exception {
        Connection connection = mock(Connection.class);
        when(connection.lifecycle()).thenReturn(Connection.Lifecycle.READY);
        when(connection.accountId()).thenReturn("42");
        when(connection.allowTyping()).thenReturn(true);
        BinaryWebSocketFrame frame = frame(DispatchTestSupport.frame(ClientFrame.newBuilder()
                .setTyping(TypingSignal.newBuilder().setPeerAccountId("43"))
                .build()));
        try {
            server.onFrame(connection, frame);
        } finally {
            ReferenceCountUtil.release(frame);
        }

        ArgumentCaptor<byte[]> payload = ArgumentCaptor.forClass(byte[].class);
        verify(typingRelay).relay(eq("43"), payload.capture());
        ServerFrame serverFrame = ServerFrame.parseFrom(payload.getValue());
        assertTrue(serverFrame.hasTyping());
        assertEquals("42", serverFrame.getTyping().getSenderId());
        assertEquals(5000, serverFrame.getTyping().getExpiresInMs());
        assertTrue(Instant.parse(serverFrame.getTyping().getSentAt())
                .isBefore(Instant.now().plusSeconds(5)));
    }

    @Test
    void typingIsDroppedWhenThrottledOrTargetingSelf() {
        Connection connection = mock(Connection.class);
        when(connection.lifecycle()).thenReturn(Connection.Lifecycle.READY);
        when(connection.accountId()).thenReturn("42");
        when(connection.allowTyping()).thenReturn(false);
        BinaryWebSocketFrame self = frame(DispatchTestSupport.frame(ClientFrame.newBuilder()
                .setTyping(TypingSignal.newBuilder().setPeerAccountId("42"))
                .build()));
        try {
            server.onFrame(connection, self);
        } finally {
            ReferenceCountUtil.release(self);
        }

        BinaryWebSocketFrame throttled = frame(DispatchTestSupport.frame(ClientFrame.newBuilder()
                .setTyping(TypingSignal.newBuilder().setPeerAccountId("43"))
                .build()));
        try {
            server.onFrame(connection, throttled);
        } finally {
            ReferenceCountUtil.release(throttled);
        }

        verifyNoInteractions(typingRelay);
    }

    @Test
    void typingBeforeReadyClosesTheConnection() {
        Connection connection = mock(Connection.class);
        when(connection.lifecycle()).thenReturn(Connection.Lifecycle.REGISTERING);
        BinaryWebSocketFrame frame = frame(DispatchTestSupport.frame(ClientFrame.newBuilder()
                .setTyping(TypingSignal.newBuilder().setPeerAccountId("43"))
                .build()));
        try {
            server.onFrame(connection, frame);
        } finally {
            ReferenceCountUtil.release(frame);
        }

        verify(connection).close();
        verifyNoInteractions(typingRelay);
    }

    private static BinaryWebSocketFrame frame(byte[] bytes) {
        return new BinaryWebSocketFrame(Unpooled.wrappedBuffer(bytes));
    }
}
