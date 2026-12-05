package im.mondchat.dispatch.access.ws;

import im.mondchat.dispatch.service.connection.ConnectionTransport;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.ChannelOutboundBuffer;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

final class WebSocketConnectionTransport implements ConnectionTransport {
    private static final Logger log = LoggerFactory.getLogger(WebSocketConnectionTransport.class);

    private final Channel channel;
    private final WebSocketFrameCodec codec;
    private volatile Consumer<Boolean> writabilityListener;
    private boolean listenerInstalled;

    WebSocketConnectionTransport(Channel channel, WebSocketFrameCodec codec) {
        this.channel = channel;
        this.codec = codec;
    }

    @Override
    public void onWritabilityChanged(Consumer<Boolean> listener) {
        writabilityListener = listener;
        if (listenerInstalled) {
            return;
        }
        listenerInstalled = true;
        channel.pipeline().addLast("dispatch-backpressure", new ChannelInboundHandlerAdapter() {
            @Override
            public void channelWritabilityChanged(ChannelHandlerContext ctx) {
                Consumer<Boolean> current = writabilityListener;
                if (current != null) {
                    current.accept(ctx.channel().isWritable());
                }
            }
        });
    }

    @Override
    public CompletableFuture<Boolean> sendReady(String connectionId, int heartbeatIntervalMs) {
        try {
            return write(codec.encodeReady(connectionId, heartbeatIntervalMs));
        } catch (WebSocketFrameCodec.InvalidFrameException e) {
            return CompletableFuture.completedFuture(false);
        }
    }

    @Override
    public CompletableFuture<Boolean> sendHeartbeatAck() {
        try {
            return write(codec.encodeHeartbeatAck());
        } catch (WebSocketFrameCodec.InvalidFrameException e) {
            return CompletableFuture.completedFuture(false);
        }
    }

    @Override
    public CompletableFuture<Boolean> sendServerFrame(byte[] serverFrame) {
        try {
            return write(codec.encodeServerFrame(serverFrame));
        } catch (WebSocketFrameCodec.InvalidFrameException e) {
            return CompletableFuture.completedFuture(false);
        }
    }

    @Override
    public boolean isWritable() {
        return channel.isWritable();
    }

    @Override
    public long pendingWriteBytes() {
        ChannelOutboundBuffer outbound = channel.unsafe().outboundBuffer();
        return outbound == null ? 0 : outbound.totalPendingWriteBytes();
    }

    @Override
    public void close() {
        channel.close();
    }

    private CompletableFuture<Boolean> write(byte[] framed) {
        CompletableFuture<Boolean> result = new CompletableFuture<>();
        ByteBuf payload = Unpooled.wrappedBuffer(framed);
        try {
            ChannelFuture write = channel.writeAndFlush(new BinaryWebSocketFrame(payload));
            write.addListener((ChannelFutureListener) future -> {
                if (!future.isSuccess()) {
                    log.warn("WS write failed: {}", future.cause());
                    result.complete(false);
                } else {
                    result.complete(true);
                }
            });
        } catch (RuntimeException e) {
            ReferenceCountUtil.release(payload);
            result.complete(false);
        }
        return result;
    }
}
