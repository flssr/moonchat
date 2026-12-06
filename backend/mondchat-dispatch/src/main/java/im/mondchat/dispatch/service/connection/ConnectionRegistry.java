package im.mondchat.dispatch.service.connection;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

public final class ConnectionRegistry {
    private final ConcurrentHashMap<UUID, Connection> connections = new ConcurrentHashMap<>();

    public void add(Connection connection) {
        connections.putIfAbsent(connection.connectionId(), connection);
    }

    public void remove(Connection connection) {
        connections.remove(connection.connectionId(), connection);
    }

    public Optional<Connection> find(UUID connectionId) {
        return Optional.ofNullable(connections.get(connectionId));
    }

    public List<Connection> all() {
        return List.copyOf(connections.values());
    }

    public List<Connection> byAccount(String accountId) {
        if (accountId == null || accountId.isBlank()) {
            return List.of();
        }
        return connections.values().stream()
                .filter(connection -> accountId.equals(connection.accountId()))
                .toList();
    }

    public Optional<ConnectionSnapshot> snapshot(UUID connectionId, String expectedAccountId) {
        Connection connection = connections.get(connectionId);
        if (connection == null || expectedAccountId == null
                || !expectedAccountId.equals(connection.accountId())) {
            return Optional.empty();
        }
        return Optional.of(new ConnectionSnapshot(connection.connectionId(), connection.accountId(),
                connection.nodeId(), connection.lifecycle()));
    }
}
