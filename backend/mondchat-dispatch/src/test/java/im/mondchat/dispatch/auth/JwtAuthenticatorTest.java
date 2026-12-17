package im.mondchat.dispatch.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import im.mondchat.dispatch.DispatchTestSupport;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class JwtAuthenticatorTest {
    private final Instant now = Instant.parse("2026-12-03T00:00:00Z");
    private final JwtAuthenticator authenticator = new JwtAuthenticator(
            DispatchTestSupport.SECRET,
            DispatchTestSupport.ISSUER,
            DispatchTestSupport.AUDIENCE,
            Clock.fixed(now, ZoneOffset.UTC));

    @Test
    void acceptsOnlyMatchingClaimsAndFreshExpiration() {
        var account = authenticator.verify(
                DispatchTestSupport.token("42", "mondchat", "mondchat-client", now.plusSeconds(1)));
        assertEquals("42", account.id());
        assertEquals(now.plusSeconds(1), account.expiresAt());
    }

    @Test
    void rejectsWrongIssuerAudienceExpirationOrSignature() {
        assertThrows(
                JwtAuthenticator.AuthenticationException.class,
                () -> authenticator.verify(
                        DispatchTestSupport.token("42", "other", "mondchat-client", now.plusSeconds(1))));
        assertThrows(
                JwtAuthenticator.AuthenticationException.class,
                () -> authenticator.verify(DispatchTestSupport.token("42", "mondchat", "other", now.plusSeconds(1))));
        assertThrows(
                JwtAuthenticator.AuthenticationException.class,
                () -> authenticator.verify(DispatchTestSupport.token("42", "mondchat", "mondchat-client", now)));
        assertThrows(JwtAuthenticator.AuthenticationException.class, () -> authenticator.verify("not-a-jwt"));
    }

    @Test
    void usesConfiguredIssuerAndAudience() {
        JwtAuthenticator custom =
                new JwtAuthenticator(DispatchTestSupport.SECRET, "custom", "clients", Clock.fixed(now, ZoneOffset.UTC));
        assertEquals(
                "42",
                custom.verify(DispatchTestSupport.token("42", "custom", "clients", now.plusSeconds(1)))
                        .id());
    }
}
