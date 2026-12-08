package im.mondchat.biz.service.authz;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class AuthzKeysTest {

    @Test
    void dmKey使用数值升序而非字符串序() {
        assertThat(AuthzKeys.dm(9L, 10L)).isEqualTo("mondchat:authz:v1:dm:9:10");
        assertThat(AuthzKeys.dm(10L, 9L)).isEqualTo("mondchat:authz:v1:dm:9:10");
        assertThat(AuthzKeys.dm(100000002L, 100000001L))
                .isEqualTo("mondchat:authz:v1:dm:100000001:100000002");
        assertThat(AuthzKeys.dm(Long.MAX_VALUE, 1L))
                .isEqualTo("mondchat:authz:v1:dm:1:" + Long.MAX_VALUE);
    }

    @Test
    void 三类key格式精确且命名空间互不碰撞() {
        String account = AuthzKeys.accountActive(42L);
        String dm = AuthzKeys.dm(42L, 42L);
        String room = AuthzKeys.room(42L, 42L);

        assertThat(account).isEqualTo("mondchat:authz:v1:account:42:active");
        assertThat(dm).isEqualTo("mondchat:authz:v1:dm:42:42");
        assertThat(room).isEqualTo("mondchat:authz:v1:room:42:42");
        assertThat(account).isNotEqualTo(dm).isNotEqualTo(room);
        assertThat(dm).isNotEqualTo(room);
    }
}
