package im.mondchat.dispatch.access.ws;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import im.mondchat.common.ws.Authenticate;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.Heartbeat;
import im.mondchat.dispatch.DispatchTestSupport;
import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionFactory;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import io.netty.buffer.Unpooled;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class DispatchWebSocketServerFrameTest {
    private final ConnectionFactory factory = mock(ConnectionFactory.class);
    private final DispatchWebSocketServer server = new DispatchWebSocketServer("127.0.0.1", 19610, 1024,
            32, 128, Duration.ofSeconds(1), factory, mock(ConnectionRegistry.class));

    @Test
    void malformedLengthPrefixClosesTheConnection() {
        Connection connection = mock(Connection.class);
        BinaryWebSocketFrame frame = frame(new byte[]{5, 1});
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

        BinaryWebSocketFrame heartbeat = frame(DispatchTestSupport.frame(ClientFrame.newBuilder()
                .setHeartbeat(Heartbeat.newBuilder())
                .build()));
        try {
            server.onFrame(connection, heartbeat);
        } finally {
            ReferenceCountUtil.release(heartbeat);
        }
        verify(connection).heartbeat();
    }

    private static BinaryWebSocketFrame frame(byte[] bytes) {
        return new BinaryWebSocketFrame(Unpooled.wrappedBuffer(bytes));
    }
}
