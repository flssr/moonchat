package im.mondchat.dispatch.auth;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.time.Clock;
import java.time.Instant;

public final class JwtAuthenticator {
    private final byte[] secret;
    private final String issuer;
    private final String audience;
    private final Clock clock;

    public JwtAuthenticator(String secret, String issuer, String audience) {
        this(secret, issuer, audience, Clock.systemUTC());
    }

    public JwtAuthenticator(String secret, String issuer, String audience, Clock clock) {
        this.secret = secret.getBytes(StandardCharsets.UTF_8);
        this.issuer = issuer;
        this.audience = audience;
        this.clock = clock;
    }

    public Account verify(String token) {
        try {
            if (token == null || token.length() > 16_384) {
                throw new AuthenticationException();
            }
            SignedJWT jwt = SignedJWT.parse(token);
            JWTClaimsSet claims = jwt.getJWTClaimsSet();
            if (!JWSAlgorithm.HS256.equals(jwt.getHeader().getAlgorithm())
                    || !issuer.equals(claims.getIssuer())
                    || claims.getAudience() == null
                    || !claims.getAudience().contains(audience)
                    || claims.getExpirationTime() == null
                    || !claims.getExpirationTime().toInstant().isAfter(clock.instant())
                    || claims.getSubject() == null
                    || !claims.getSubject().matches("[1-9][0-9]*")
                    || !jwt.verify(new MACVerifier(secret))) {
                throw new AuthenticationException();
            }
            return new Account(claims.getSubject(), claims.getExpirationTime().toInstant());
        } catch (ParseException | JOSEException | IllegalArgumentException e) {
            throw new AuthenticationException();
        }
    }

    public record Account(String id, Instant expiresAt) {}

    public static final class AuthenticationException extends RuntimeException {}
}
