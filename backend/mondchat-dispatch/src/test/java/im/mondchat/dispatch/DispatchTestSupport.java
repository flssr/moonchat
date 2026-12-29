package im.mondchat.dispatch;

import com.google.protobuf.CodedInputStream;
import com.google.protobuf.CodedOutputStream;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.ServerFrame;
import im.mondchat.dispatch.config.DispatchProperties;
import im.mondchat.dispatch.service.connection.ConnectionPolicy;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;

public final class DispatchTestSupport {
    public static final String SECRET = "dispatch-test-secret-0123456789abcdef";
    public static final String ISSUER = "mondchat";
    public static final String AUDIENCE = "mondchat-client";

    private DispatchTestSupport() {}

    public static DispatchProperties properties(Duration heartbeat, Duration ttl, int maxPendingBytes) {
        return new DispatchProperties(
                new DispatchProperties.Auth(SECRET, ISSUER, AUDIENCE),
                "node-a",
                "127.0.0.1",
                10510,
                10511,
                "node-a:10511",
                heartbeat,
                ttl,
                Duration.ofMillis(200),
                Duration.ofMillis(200),
                Duration.ofMillis(200),
                Duration.ofSeconds(1),
                Duration.ofSeconds(60),
                10,
                1024,
                1024,
                maxPendingBytes,
                16,
                32,
                128,
                64,
                2_097_152,
                1024);
    }

    public static DispatchProperties properties() {
        return properties(Duration.ofMillis(100), Duration.ofMillis(300), 1024);
    }

    public static ConnectionPolicy connectionPolicy(Duration heartbeat, Duration ttl, int maxPendingBytes) {
        return connectionPolicy(heartbeat, ttl, maxPendingBytes, Duration.ofSeconds(60), 10);
    }

    public static ConnectionPolicy connectionPolicy(
            Duration heartbeat,
            Duration ttl,
            int maxPendingBytes,
            Duration typingFanoutWindow,
            int typingMaxDistinctPeers) {
        return new ConnectionPolicy(
                "node-a",
                "node-a:10511",
                heartbeat,
                ttl,
                Duration.ofMillis(200),
                Duration.ofMillis(200),
                Duration.ofMillis(200),
                typingFanoutWindow,
                typingMaxDistinctPeers,
                maxPendingBytes);
    }

    public static ConnectionPolicy connectionPolicy() {
        return connectionPolicy(Duration.ofMillis(100), Duration.ofMillis(300), 1024);
    }

    public static String token(String subject, String issuer, String audience, Instant expiresAt) {
        try {
            JWTClaimsSet claims = new JWTClaimsSet.Builder()
                    .subject(subject)
                    .issuer(issuer)
                    .audience(audience)
                    .expirationTime(java.util.Date.from(expiresAt))
                    .build();
            SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims);
            jwt.sign(new MACSigner(SECRET.getBytes(StandardCharsets.UTF_8)));
            return jwt.serialize();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    public static String validToken() {
        return token("42", ISSUER, AUDIENCE, Instant.now().plusSeconds(60));
    }

    public static byte[] frame(ClientFrame frame) {
        return encode(frame.toByteArray());
    }

    public static byte[] encode(byte[] message) {
        byte[] framed = new byte[CodedOutputStream.computeUInt32SizeNoTag(message.length) + message.length];
        CodedOutputStream output = CodedOutputStream.newInstance(framed);
        try {
            output.writeUInt32NoTag(message.length);
            output.writeRawBytes(message);
            output.checkNoSpaceLeft();
            return framed;
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    public static ServerFrame serverFrame(byte[] framed) throws Exception {
        CodedInputStream input = CodedInputStream.newInstance(framed);
        int length = input.readRawVarint32();
        byte[] message = input.readRawBytes(length);
        if (!input.isAtEnd()) {
            throw new AssertionError("trailing bytes in WS frame");
        }
        return ServerFrame.parseFrom(message);
    }
}
