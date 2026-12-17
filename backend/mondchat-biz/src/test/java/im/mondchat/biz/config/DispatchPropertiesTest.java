package im.mondchat.biz.config;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;
import org.junit.jupiter.api.Test;

class DispatchPropertiesTest {
    @Test
    void defaultsLocalGatewayToTheImEndpoint() {
        DispatchProperties properties = new DispatchProperties(null, null, 0, 0, null, 0);

        assertEquals("ws://localhost:10510/im", properties.gatewayUrl());
        assertEquals(List.of(), properties.targets());
    }

    @Test
    void keepsAnExplicitGatewayUrl() {
        DispatchProperties properties = new DispatchProperties(
                List.of("dispatch:10511"), "wss://api.mondchat.com/im", 2, 16, java.time.Duration.ofSeconds(2), 8);

        assertEquals("wss://api.mondchat.com/im", properties.gatewayUrl());
    }
}
