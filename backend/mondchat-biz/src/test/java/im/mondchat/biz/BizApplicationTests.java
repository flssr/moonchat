package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import im.mondchat.biz.config.LimitProperties;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessException;

/**
 * 上下文装配与迁移结果：PG 与 Redis 都跑在容器里，迁移由 Flyway 在启动时执行。
 * PostgreSQL 用 17，Redis 用 8.0.3。
 */
class BizApplicationTests extends ApiTestSupport {

    @Autowired
    private LimitProperties limitProperties;

    @Test
    void 上下文装配起来() {
        assertThat(mockMvc).isNotNull();
        assertThat(jdbc).isNotNull();
    }

    @Test
    void 邮箱验证码限流默认值() {
        assertThat(limitProperties.emailCodeCooldownSeconds()).isEqualTo(60);
        assertThat(limitProperties.emailCodePerHourPerEmail()).isEqualTo(5);
        assertThat(limitProperties.emailCodePerHourPerIp()).isEqualTo(300);
    }

    @Test
    void 迁移建齐十四张表() {
        List<String> tables = jdbc.queryForList("""
                select table_name from information_schema.tables
                where table_schema = 'public' and table_name <> 'flyway_schema_history'
                order by table_name
                """, String.class);

        assertThat(tables)
                .containsExactly(
                        "account",
                        "account_conversation_state",
                        "account_info",
                        "account_room",
                        "blocklist",
                        "conversation",
                        "friendship",
                        "friendship_reverse",
                        "message",
                        "room_info",
                        "room_join_request",
                        "room_member",
                        "sticker",
                        "sticker_pack");
    }

    @Test
    void 规范序与唯一约束真的生效() {
        // 好友主表要求小 id 在前
        assertThatThrownBy(() -> jdbc.update("""
                insert into friendship (account_id, peer_account_id, status, requested_by)
                values (9, 3, 'pending', 9)
                """)).isInstanceOf(DataAccessException.class);

        // 黑名单不能拉黑自己
        assertThatThrownBy(() -> jdbc.update("""
                insert into blocklist (owner_account_id, blocked_account_id) values (9, 9)
                """)).isInstanceOf(DataAccessException.class);

        // 真人邮箱唯一
        jdbc.update("""
                insert into account_info (account_id, display_name, email, credential_hash)
                values (90001, '重复邮箱 a', 'dup@example.com', 'bcrypt$2a$10$dupa')
                """);
        assertThatThrownBy(() -> jdbc.update("""
                insert into account_info (account_id, display_name, email, credential_hash)
                values (90002, '重复邮箱 b', 'dup@example.com', 'bcrypt$2a$10$dupb')
                """)).isInstanceOf(DataAccessException.class);
    }
}
