package im.mondchat.dispatch.config;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import im.mondchat.dispatch.DispatchTestSupport;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class DispatchPropertiesTest {
    @Test
    void requiresExplicitStrongSecret() {
        assertThrows(
                IllegalArgumentException.class,
                () -> new DispatchProperties(
                        new DispatchProperties.Auth(null, "mondchat", "mondchat-client"),
                        "node",
                        "127.0.0.1",
                        10510,
                        10511,
                        "node:10511",
                        Duration.ofSeconds(10),
                        Duration.ofSeconds(60),
                        Duration.ofSeconds(5),
                        Duration.ofSeconds(5),
                        Duration.ofSeconds(5),
                        Duration.ofSeconds(10),
                        Duration.ofSeconds(60),
                        10,
                        1024,
                        1024,
                        1024,
                        16,
                        32,
                        128,
                        64,
                        2_097_152,
                        1024));
        assertThrows(
                IllegalArgumentException.class,
                () -> new DispatchProperties(
                        new DispatchProperties.Auth("short", "mondchat", "mondchat-client"),
                        "node",
                        "127.0.0.1",
                        10510,
                        10511,
                        "node:10511",
                        Duration.ofSeconds(10),
                        Duration.ofSeconds(60),
                        Duration.ofSeconds(5),
                        Duration.ofSeconds(5),
                        Duration.ofSeconds(5),
                        Duration.ofSeconds(10),
                        Duration.ofSeconds(60),
                        10,
                        1024,
                        1024,
                        1024,
                        16,
                        32,
                        128,
                        64,
                        2_097_152,
                        1024));
        assertDoesNotThrow(() -> DispatchTestSupport.properties());
    }

    @Test
    void rejectsLeaseShorterThanThreeHeartbeats() {
        assertThrows(
                IllegalArgumentException.class,
                () -> DispatchTestSupport.properties(Duration.ofSeconds(10), Duration.ofSeconds(29), 1024));
    }
}
