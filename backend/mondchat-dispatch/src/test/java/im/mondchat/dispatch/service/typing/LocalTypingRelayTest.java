package im.mondchat.dispatch.service.typing;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

class LocalTypingRelayTest {
    @Test
    void relaysTheSameFrameToEveryReadyConnectionOfThePeer() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        Connection first = mock(Connection.class);
        Connection second = mock(Connection.class);
        when(registry.byAccount("43")).thenReturn(List.of(first, second));
        when(first.pushEphemeral(any(), any())).thenReturn(CompletableFuture.completedFuture(true));
        when(second.pushEphemeral(any(), any())).thenReturn(CompletableFuture.completedFuture(true));
        byte[] frame = new byte[] {1, 2, 3};

        new LocalTypingRelay(registry).relay("43", frame);

        verify(first).pushEphemeral("43", frame);
        verify(second).pushEphemeral("43", frame);
    }

    @Test
    void offlinePeerIsSilentlyDropped() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        when(registry.byAccount("43")).thenReturn(List.of());

        new LocalTypingRelay(registry).relay("43", new byte[] {1});

        // Only the lookup happened; there is no connection to touch.
        verify(registry).byAccount("43");
    }
}
