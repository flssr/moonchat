package im.mondchat.dispatch.service.connection;

import im.mondchat.dispatch.auth.JwtAuthenticator;
import im.mondchat.dispatch.repository.route.ConnectionRouteRepository;
import im.mondchat.dispatch.service.NodeState;
import java.util.UUID;

public final class ConnectionFactory {
    private final ConnectionPolicy policy;
    private final JwtAuthenticator jwt;
    private final ConnectionRouteRepository routes;
    private final NodeState nodeState;
    private final ConnectionRegistry registry;

    public ConnectionFactory(
            ConnectionPolicy policy,
            JwtAuthenticator jwt,
            ConnectionRouteRepository routes,
            NodeState nodeState,
            ConnectionRegistry registry) {
        this.policy = policy;
        this.jwt = jwt;
        this.routes = routes;
        this.nodeState = nodeState;
        this.registry = registry;
    }

    public Connection create(ConnectionTransport transport, ConnectionExecutor executor) {
        return new Connection(UUID.randomUUID(), policy, jwt, routes, nodeState, transport, executor, registry::remove);
    }
}
