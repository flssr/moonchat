package im.mondchat.dispatch.access.ws;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import im.mondchat.common.ws.Authenticate;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.dispatch.DispatchTestSupport;
import io.netty.buffer.Unpooled;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import java.util.Arrays;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class WebSocketFrameCodecTest {
    private final WebSocketFrameCodec codec = new WebSocketFrameCodec(1024);

    @Test
    void decodesOneFramedClientMessageAndRejectsMalformedLengths() throws Exception {
        ClientFrame expected = clientFrame();
        BinaryWebSocketFrame valid = frame(DispatchTestSupport.frame(expected));
        try {
            assertEquals(expected, codec.decode(valid));
        } finally {
            ReferenceCountUtil.release(valid);
        }

        BinaryWebSocketFrame shortPrefix = frame(new byte[] {5, 1});
        try {
            assertThrows(WebSocketFrameCodec.InvalidFrameException.class, () -> codec.decode(shortPrefix));
        } finally {
            ReferenceCountUtil.release(shortPrefix);
        }

        byte[] framed = DispatchTestSupport.frame(expected);
        byte[] trailing = Arrays.copyOf(framed, framed.length + 1);
        BinaryWebSocketFrame withTrailing = frame(trailing);
        try {
            assertThrows(WebSocketFrameCodec.InvalidFrameException.class, () -> codec.decode(withTrailing));
        } finally {
            ReferenceCountUtil.release(withTrailing);
        }
    }

    @Test
    void encodesReadyHeartbeatAndOpaqueServerFrames() throws Exception {
        String connectionId = UUID.randomUUID().toString();
        byte[] ready = codec.encodeReady(connectionId, 100);
        assertEquals(
                connectionId, DispatchTestSupport.serverFrame(ready).getReady().getConnectionId());
        assertEquals(100, DispatchTestSupport.serverFrame(ready).getReady().getHeartbeatIntervalMs());
        assertTrue(DispatchTestSupport.serverFrame(codec.encodeHeartbeatAck()).hasHeartbeatAck());

        byte[] opaque = new byte[] {0, (byte) 0xff, 7, 8};
        assertArrayEquals(DispatchTestSupport.encode(opaque), codec.encodeServerFrame(opaque));
    }

    @Test
    void rejectsOversizedInboundAndOutboundFrames() {
        WebSocketFrameCodec small = new WebSocketFrameCodec(4);
        BinaryWebSocketFrame oversizedInbound = frame(new byte[] {1, 2, 3, 4, 5});
        try {
            assertThrows(WebSocketFrameCodec.InvalidFrameException.class, () -> small.decode(oversizedInbound));
        } finally {
            ReferenceCountUtil.release(oversizedInbound);
        }
        assertThrows(
                WebSocketFrameCodec.InvalidFrameException.class,
                () -> new WebSocketFrameCodec(8).encodeServerFrame(new byte[100]));
    }

    private static BinaryWebSocketFrame frame(byte[] bytes) {
        return new BinaryWebSocketFrame(Unpooled.wrappedBuffer(bytes));
    }

    private static ClientFrame clientFrame() {
        return ClientFrame.newBuilder()
                .setAuthenticate(Authenticate.newBuilder().setJwt("jwt"))
                .build();
    }
}
