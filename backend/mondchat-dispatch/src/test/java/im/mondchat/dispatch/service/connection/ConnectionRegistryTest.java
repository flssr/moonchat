package im.mondchat.dispatch.service.connection;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ConnectionRegistryTest {
    @Test
    void removesOnlyTheExactConnectionInstance() {
        ConnectionRegistry registry = new ConnectionRegistry();
        UUID id = UUID.randomUUID();
        Connection first = connection(id, "42");
        Connection second = connection(id, "42");

        registry.add(first);
        registry.remove(second);
        assertSame(first, registry.find(id).orElseThrow());

        registry.remove(first);
        assertTrue(registry.find(id).isEmpty());
    }

    @Test
    void allReturnsAReadOnlySnapshot() {
        ConnectionRegistry registry = new ConnectionRegistry();
        Connection first = connection(UUID.randomUUID(), "42");
        Connection second = connection(UUID.randomUUID(), "43");
        registry.add(first);

        List<Connection> snapshot = registry.all();
        registry.add(second);

        assertEquals(List.of(first), snapshot);
        assertEquals(2, registry.all().size());
    }

    @Test
    void byAccountReturnsOnlyTheRequestedAccountsConnections() {
        ConnectionRegistry registry = new ConnectionRegistry();
        Connection first = connection(UUID.randomUUID(), "42");
        Connection second = connection(UUID.randomUUID(), "42");
        Connection other = connection(UUID.randomUUID(), "43");
        registry.add(first);
        registry.add(second);
        registry.add(other);

        assertEquals(2, registry.byAccount("42").size());
        assertTrue(registry.byAccount("42").containsAll(List.of(first, second)));
        assertEquals(List.of(other), registry.byAccount("43"));
        assertTrue(registry.byAccount("44").isEmpty());
        assertTrue(registry.byAccount(null).isEmpty());
    }

    @Test
    void snapshotRequiresMatchingAccount() {
        ConnectionRegistry registry = new ConnectionRegistry();
        UUID id = UUID.randomUUID();
        Connection connection = connection(id, "42");
        when(connection.lifecycle()).thenReturn(Connection.Lifecycle.READY);
        registry.add(connection);

        ConnectionSnapshot snapshot = registry.snapshot(id, "42").orElseThrow();
        assertEquals(id, snapshot.connectionId());
        assertEquals("42", snapshot.accountId());
        assertEquals("node-a", snapshot.nodeId());
        assertEquals(Connection.Lifecycle.READY, snapshot.lifecycle());

        assertTrue(registry.snapshot(id, "43").isEmpty());
        assertTrue(registry.snapshot(UUID.randomUUID(), "42").isEmpty());
        assertFalse(registry.all().isEmpty());
    }

    private static Connection connection(UUID id, String accountId) {
        Connection connection = mock(Connection.class);
        when(connection.connectionId()).thenReturn(id);
        when(connection.accountId()).thenReturn(accountId);
        when(connection.nodeId()).thenReturn("node-a");
        return connection;
    }
}
