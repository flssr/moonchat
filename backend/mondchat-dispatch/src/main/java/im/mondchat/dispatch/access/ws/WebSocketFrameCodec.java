package im.mondchat.dispatch.access.ws;

import com.google.protobuf.CodedInputStream;
import com.google.protobuf.CodedOutputStream;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.HeartbeatAck;
import im.mondchat.common.ws.Ready;
import im.mondchat.common.ws.ServerFrame;
import io.netty.buffer.ByteBuf;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import java.io.IOException;

final class WebSocketFrameCodec {
    private final int maxFrameBytes;

    WebSocketFrameCodec(int maxFrameBytes) {
        this.maxFrameBytes = maxFrameBytes;
    }

    ClientFrame decode(BinaryWebSocketFrame frame) throws InvalidFrameException {
        ByteBuf content = frame.content();
        int readable = content.readableBytes();
        if (readable > maxFrameBytes) {
            throw new InvalidFrameException();
        }
        byte[] bytes = new byte[readable];
        content.getBytes(content.readerIndex(), bytes);
        try {
            CodedInputStream input = CodedInputStream.newInstance(bytes);
            int length = input.readRawVarint32();
            int prefixBytes = input.getTotalBytesRead();
            if (prefixBytes > 5 || length < 0 || length != bytes.length - prefixBytes) {
                throw new InvalidFrameException();
            }
            ClientFrame clientFrame = ClientFrame.parseFrom(input);
            if (!input.isAtEnd()) {
                throw new InvalidFrameException();
            }
            return clientFrame;
        } catch (IOException e) {
            throw new InvalidFrameException();
        }
    }

    byte[] encodeReady(String connectionId, int heartbeatIntervalMs) throws InvalidFrameException {
        ServerFrame ready = ServerFrame.newBuilder()
                .setReady(Ready.newBuilder()
                        .setConnectionId(connectionId)
                        .setHeartbeatIntervalMs(heartbeatIntervalMs))
                .build();
        return encodeChecked(ready.toByteArray());
    }

    byte[] encodeHeartbeatAck() throws InvalidFrameException {
        return encodeChecked(ServerFrame.newBuilder()
                .setHeartbeatAck(HeartbeatAck.newBuilder())
                .build()
                .toByteArray());
    }

    byte[] encodeServerFrame(byte[] serverFrame) throws InvalidFrameException {
        return encodeChecked(serverFrame);
    }

    private byte[] encodeChecked(byte[] message) throws InvalidFrameException {
        byte[] framed = encode(message);
        if (framed.length > maxFrameBytes) {
            throw new InvalidFrameException();
        }
        return framed;
    }

    private static byte[] encode(byte[] message) {
        byte[] framed = new byte[CodedOutputStream.computeUInt32SizeNoTag(message.length) + message.length];
        CodedOutputStream output = CodedOutputStream.newInstance(framed);
        try {
            output.writeUInt32NoTag(message.length);
            output.writeRawBytes(message);
            output.checkNoSpaceLeft();
            return framed;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    static final class InvalidFrameException extends Exception {
        InvalidFrameException() {
            super(null, null, false, false);
        }
    }
}
