package im.mondchat.biz.service.captcha;

/**
 * 注册人机验证抽象：生产走阿里云验证码 2.0 `VerifyIntelligentCaptcha`，测试替换为内存桩，不依赖外网。
 */
public interface CaptchaVerifier {

    /** 返回客户端初始化 H5 SDK 所需的公开参数；未配置时抛出 `503 captcha_unavailable`。 */
    ClientConfig clientConfig();

    /** 校验客户端返回的 `captchaVerifyParam`；未配置抛 `503 captcha_unavailable`，不通过抛 `400 captcha_failed`。 */
    void verify(String captchaVerifyParam);

    record ClientConfig(String prefix, String sceneId, String region) {
    }
}
