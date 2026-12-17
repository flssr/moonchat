package im.mondchat.dispatch.access.ws;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import im.mondchat.dispatch.DispatchTestSupport;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class WebSocketConnectionTransportTest {
    @Test
    void writesOpaqueFrameAndReadyOnTheNettyChannel() throws Exception {
        EmbeddedChannel channel = new EmbeddedChannel();
        try {
            WebSocketConnectionTransport transport =
                    new WebSocketConnectionTransport(channel, new WebSocketFrameCodec(1024));
            byte[] opaque = new byte[] {0, (byte) 0xff, 7};
            assertTrue(transport.sendServerFrame(opaque).get(1, TimeUnit.SECONDS));
            assertArrayEquals(DispatchTestSupport.encode(opaque), readBytes(channel));

            assertTrue(transport.sendHeartbeatAck().get(1, TimeUnit.SECONDS));
            assertTrue(DispatchTestSupport.serverFrame(readBytes(channel)).hasHeartbeatAck());

            String connectionId = UUID.randomUUID().toString();
            assertTrue(transport.sendReady(connectionId, 100).get(1, TimeUnit.SECONDS));
            assertEquals(
                    connectionId,
                    DispatchTestSupport.serverFrame(readBytes(channel))
                            .getReady()
                            .getConnectionId());
            assertEquals(0, transport.pendingWriteBytes());

            transport.close();
        } finally {
            channel.finishAndReleaseAll();
        }
    }

    @Test
    void doesNotWriteFramesLargerThanTheConfiguredMaximum() throws Exception {
        EmbeddedChannel channel = new EmbeddedChannel();
        try {
            WebSocketConnectionTransport transport =
                    new WebSocketConnectionTransport(channel, new WebSocketFrameCodec(4));
            assertFalse(transport.sendServerFrame(new byte[10]).get(1, TimeUnit.SECONDS));
            assertNull(channel.readOutbound());
        } finally {
            channel.finishAndReleaseAll();
        }
    }

    private static byte[] readBytes(EmbeddedChannel channel) {
        BinaryWebSocketFrame frame = channel.readOutbound();
        if (frame == null) {
            return null;
        }
        try {
            byte[] bytes = new byte[frame.content().readableBytes()];
            frame.content().getBytes(frame.content().readerIndex(), bytes);
            return bytes;
        } finally {
            ReferenceCountUtil.release(frame);
        }
    }
}
