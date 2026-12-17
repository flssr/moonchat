package im.mondchat.biz.service.captcha.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.aliyun.captcha20230305.models.VerifyIntelligentCaptchaRequest;
import com.aliyun.captcha20230305.models.VerifyIntelligentCaptchaResponse;
import com.aliyun.captcha20230305.models.VerifyIntelligentCaptchaResponseBody;
import com.aliyun.tea.TeaException;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.CaptchaProperties;
import im.mondchat.biz.service.captcha.CaptchaVerifier;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

class AliyunCaptchaVerifierTest {

    private static CaptchaProperties configuredProps() {
        return new CaptchaProperties(
                "pfx123", "", "scene456", "ak-test", "sk-test", "cn", "captcha.cn-shanghai.aliyuncs.com");
    }

    @Test
    void 未配置凭证时返回captcha_unavailable() {
        CaptchaProperties missingAk = new CaptchaProperties("pfx123", "", "scene456", "", "", "cn", null);
        AliyunCaptchaVerifier verifier = new AliyunCaptchaVerifier(missingAk);

        assertThatThrownBy(verifier::clientConfig)
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException api = (ApiException) e;
                    assertThat(api.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(api.getCode()).isEqualTo("captcha_unavailable");
                });

        assertThatThrownBy(() -> verifier.verify("param"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).getCode()).isEqualTo("captcha_unavailable"));
    }

    @Test
    void 校验通过透传sceneId与captchaVerifyParam() {
        AtomicReference<VerifyIntelligentCaptchaRequest> captured = new AtomicReference<>();
        AliyunCaptchaVerifier verifier = new AliyunCaptchaVerifier(configuredProps(), req -> {
            captured.set(req);
            return response(true, true, "T001");
        });

        CaptchaVerifier.ClientConfig config = verifier.clientConfig();
        assertThat(config.prefix()).isEqualTo("pfx123");
        assertThat(config.sceneId()).isEqualTo("scene456");
        assertThat(config.region()).isEqualTo("cn");

        verifier.verify("client-param-xyz");
        assertThat(captured.get().getSceneId()).isEqualTo("scene456");
        assertThat(captured.get().getCaptchaVerifyParam()).isEqualTo("client-param-xyz");
    }

    @Test
    void 校验不通过返回captcha_failed() {
        AliyunCaptchaVerifier verifier =
                new AliyunCaptchaVerifier(configuredProps(), req -> response(true, false, "F001"));

        assertThatThrownBy(() -> verifier.verify("bad-param"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException api = (ApiException) e;
                    assertThat(api.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(api.getCode()).isEqualTo("captcha_failed");
                });
    }

    @Test
    void 上游异常或权限失败返回captcha_unavailable() {
        AliyunCaptchaVerifier verifier = new AliyunCaptchaVerifier(configuredProps(), req -> {
            throw new TeaException(Map.of("code", "Forbidden.RAM", "message", "No permission"));
        });

        assertThatThrownBy(() -> verifier.verify("any"))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException api = (ApiException) e;
                    assertThat(api.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(api.getCode()).isEqualTo("captcha_unavailable");
                    assertThat(api.getMessage()).doesNotContain("Forbidden.RAM");
                });
    }

    private static VerifyIntelligentCaptchaResponse response(boolean success, boolean verifyResult, String verifyCode) {
        VerifyIntelligentCaptchaResponseBody.VerifyIntelligentCaptchaResponseBodyResult result =
                new VerifyIntelligentCaptchaResponseBody.VerifyIntelligentCaptchaResponseBodyResult()
                        .setVerifyResult(verifyResult)
                        .setVerifyCode(verifyCode);
        VerifyIntelligentCaptchaResponseBody body = new VerifyIntelligentCaptchaResponseBody()
                .setSuccess(success)
                .setCode("Success")
                .setResult(result);
        return new VerifyIntelligentCaptchaResponse().setBody(body);
    }
}
