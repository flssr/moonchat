package im.mondchat.biz.controller.account;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class AuthControllerClientIpTest {

    private static MockHttpServletRequest request(String remoteAddr, String forwardedFor) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(remoteAddr);
        if (forwardedFor != null) {
            request.addHeader("X-Forwarded-For", forwardedFor);
        }
        return request;
    }

    @Test
    void 私有回环与内网代理取XFF最右端非空项() {
        assertThat(AuthController.resolveClientIp(request("172.19.0.1", "192.0.2.1, 203.0.113.7")))
                .isEqualTo("203.0.113.7");
        assertThat(AuthController.resolveClientIp(request("10.1.2.3", " 192.0.2.1 , 203.0.113.8 , ")))
                .isEqualTo("203.0.113.8");
        assertThat(AuthController.resolveClientIp(request("192.168.1.5", "203.0.113.9")))
                .isEqualTo("203.0.113.9");
        assertThat(AuthController.resolveClientIp(request("127.0.0.1", "192.0.2.1, 203.0.113.10")))
                .isEqualTo("203.0.113.10");
        assertThat(AuthController.resolveClientIp(request("::1", "203.0.113.11")))
                .isEqualTo("203.0.113.11");
        assertThat(AuthController.resolveClientIp(request("0:0:0:0:0:0:0:1", "203.0.113.12")))
                .isEqualTo("203.0.113.12");
        assertThat(AuthController.resolveClientIp(request("fd00::1", "203.0.113.13")))
                .isEqualTo("203.0.113.13");
        assertThat(AuthController.resolveClientIp(request("fe80::1", "203.0.113.14")))
                .isEqualTo("203.0.113.14");
    }

    @Test
    void 代理无XFF时回退remoteAddr() {
        assertThat(AuthController.resolveClientIp(request("172.19.0.1", null))).isEqualTo("172.19.0.1");
        assertThat(AuthController.resolveClientIp(request("172.19.0.1", "  ,  ")))
                .isEqualTo("172.19.0.1");
    }

    @Test
    void 公网来源与非法来源忽略XFF() {
        assertThat(AuthController.resolveClientIp(request("192.0.2.5", "203.0.113.7")))
                .isEqualTo("192.0.2.5");
        assertThat(AuthController.resolveClientIp(request("proxy.example", "203.0.113.7")))
                .isEqualTo("proxy.example");
        assertThat(AuthController.resolveClientIp(request(" ", "203.0.113.7"))).isEqualTo("unknown");
    }
}
