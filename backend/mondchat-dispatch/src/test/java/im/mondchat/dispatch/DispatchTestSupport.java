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
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;

final class DispatchTestSupport {
    static final String SECRET = "dispatch-test-secret-0123456789abcdef";
    static final String ISSUER = "mondchat";
    static final String AUDIENCE = "mondchat-client";

    private DispatchTestSupport() {
    }

    static DispatchProperties properties(Duration heartbeat, Duration ttl, int maxPendingBytes) {
        return new DispatchProperties(new DispatchProperties.Auth(SECRET, ISSUER, AUDIENCE),
                "node-a", "127.0.0.1", 10510, 10511, "node-a:10511", heartbeat, ttl,
                Duration.ofMillis(200), Duration.ofMillis(200), Duration.ofMillis(200),
                Duration.ofSeconds(1), 1024, 1024, maxPendingBytes, 16, 32, 128);
    }

    static DispatchProperties properties() {
        return properties(Duration.ofMillis(100), Duration.ofMillis(300), 1024);
    }

    static String token(String subject, String issuer, String audience, Instant expiresAt) {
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

    static String validToken() {
        return token("42", ISSUER, AUDIENCE, Instant.now().plusSeconds(60));
    }

    static byte[] frame(ClientFrame frame) {
        return encode(frame.toByteArray());
    }

    static byte[] encode(byte[] message) {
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

    static ServerFrame serverFrame(byte[] framed) throws Exception {
        CodedInputStream input = CodedInputStream.newInstance(framed);
        int length = input.readRawVarint32();
        byte[] message = input.readRawBytes(length);
        if (!input.isAtEnd()) {
            throw new AssertionError("trailing bytes in WS frame");
        }
        return ServerFrame.parseFrom(message);
    }
}
