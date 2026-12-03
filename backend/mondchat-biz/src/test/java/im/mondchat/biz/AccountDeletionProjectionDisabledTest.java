package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;

/** 生产默认不启用 Turms 投影；注销仍只依赖 PG 清理。 */
class AccountDeletionProjectionDisabledTest extends ApiTestSupport {

    @Test
    void 投影关闭时注销仍成功清理PG() throws Exception {
        Caller me = newCaller();

        mockMvc.perform(delete("/api/accounts/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"password":"secret123"}
                                """))
                .andExpect(status().isNoContent());

        assertThat(jdbc.queryForObject("select count(*) from account where id = ?", Long.class, me.accountId()))
                .isZero();
    }
}
