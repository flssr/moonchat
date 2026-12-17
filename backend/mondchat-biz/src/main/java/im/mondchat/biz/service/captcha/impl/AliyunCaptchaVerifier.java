package im.mondchat.biz.service.captcha.impl;

import com.aliyun.captcha20230305.Client;
import com.aliyun.captcha20230305.models.VerifyIntelligentCaptchaRequest;
import com.aliyun.captcha20230305.models.VerifyIntelligentCaptchaResponse;
import com.aliyun.captcha20230305.models.VerifyIntelligentCaptchaResponseBody;
import com.aliyun.tea.TeaException;
import com.aliyun.teaopenapi.models.Config;
import com.aliyun.teautil.models.RuntimeOptions;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.CaptchaProperties;
import im.mondchat.biz.service.captcha.CaptchaVerifier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

/**
 * 阿里云验证码 2.0 服务端二次校验实现。
 *
 * <p>AK/SK、身份标或场景 ID 缺省时不阻塞启动，调用时统一返回 `503 captcha_unavailable`；
 * 仅客户端校验未通过返回 `400 captcha_failed`，网络、鉴权或上游异常记日志并返回 `503 captcha_unavailable`。
 */
@Slf4j
@Service
public class AliyunCaptchaVerifier implements CaptchaVerifier {

    private static final int CONNECT_TIMEOUT_MS = 3_000;
    private static final int READ_TIMEOUT_MS = 5_000;

    @FunctionalInterface
    interface Gateway {
        VerifyIntelligentCaptchaResponse verify(VerifyIntelligentCaptchaRequest request) throws Exception;
    }

    private final CaptchaProperties properties;
    private final Gateway gateway;

    @Autowired
    public AliyunCaptchaVerifier(CaptchaProperties properties) {
        this(properties, buildGateway(properties));
    }

    AliyunCaptchaVerifier(CaptchaProperties properties, Gateway gateway) {
        this.properties = properties;
        this.gateway = gateway;
    }

    @Override
    public ClientConfig clientConfig() {
        if (!properties.configured() || gateway == null) {
            throw ApiException.captchaUnavailable();
        }
        return new ClientConfig(properties.prefix(), properties.sceneId(), properties.region());
    }

    @Override
    public void verify(String captchaVerifyParam) {
        if (!properties.configured() || gateway == null) {
            throw ApiException.captchaUnavailable();
        }
        VerifyIntelligentCaptchaRequest request = new VerifyIntelligentCaptchaRequest()
                .setSceneId(properties.sceneId())
                .setCaptchaVerifyParam(captchaVerifyParam);
        VerifyIntelligentCaptchaResponse response;
        try {
            response = gateway.verify(request);
        } catch (TeaException e) {
            log.error("阿里云人机验证接口返回异常：code={} message={}", e.getCode(), e.getMessage());
            throw ApiException.captchaUnavailable();
        } catch (Exception e) {
            log.error("调用阿里云人机验证接口失败", e);
            throw ApiException.captchaUnavailable();
        }
        VerifyIntelligentCaptchaResponseBody body = response == null ? null : response.getBody();
        if (body == null || !Boolean.TRUE.equals(body.getSuccess()) || body.getResult() == null) {
            log.warn(
                    "阿里云人机验证响应异常：code={} message={}",
                    body == null ? null : body.getCode(),
                    body == null ? null : body.getMessage());
            throw ApiException.captchaUnavailable();
        }
        if (!Boolean.TRUE.equals(body.getResult().getVerifyResult())) {
            log.warn("阿里云人机验证未通过：verifyCode={} sceneId={}", body.getResult().getVerifyCode(), properties.sceneId());
            throw ApiException.captchaFailed();
        }
    }

    private static Gateway buildGateway(CaptchaProperties properties) {
        if (!properties.configured()) {
            return null;
        }
        try {
            Config config = new Config()
                    .setAccessKeyId(properties.akId())
                    .setAccessKeySecret(properties.akSecret())
                    .setEndpoint(properties.endpoint())
                    .setConnectTimeout(CONNECT_TIMEOUT_MS)
                    .setReadTimeout(READ_TIMEOUT_MS);
            Client client = new Client(config);
            RuntimeOptions runtime = new RuntimeOptions();
            runtime.connectTimeout = CONNECT_TIMEOUT_MS;
            runtime.readTimeout = READ_TIMEOUT_MS;
            runtime.autoretry = false;
            return request -> client.verifyIntelligentCaptchaWithOptions(request, runtime);
        } catch (Exception e) {
            log.error("初始化阿里云人机验证客户端失败，将降级为 captcha_unavailable", e);
            return null;
        }
    }
}
