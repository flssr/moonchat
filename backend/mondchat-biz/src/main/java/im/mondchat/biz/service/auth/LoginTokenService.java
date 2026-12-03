package im.mondchat.biz.service.auth;

import java.time.Instant;

/** 登录 JWT 的签与验；owner 与 agent 来源都供 Dispatch 认证，并保留 Biz 限流语义。 */
public interface LoginTokenService {

    Issued issue(long accountId);

    Issued issueAgent(long accountId);

    /** 验签、issuer/audience、未过期，取出账号与来源；任何一处不合格都只回 unauthenticated。 */
    Verified verify(String token);

    record Issued(String token, Instant expiresAt) {
    }

    record Verified(long accountId, boolean agent) {
    }
}
