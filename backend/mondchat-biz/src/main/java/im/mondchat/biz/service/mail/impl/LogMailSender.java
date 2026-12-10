package im.mondchat.biz.service.mail.impl;

import im.mondchat.biz.service.mail.MailSender;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

/**
 * 日志模式发信：仅在 `MONDCHAT_MAIL_MODE=log`（默认）启用，把验证码写到日志，不访问外部 SMTP。
 */
@Slf4j
@Service
@ConditionalOnProperty(name = "mondchat.mail.mode", havingValue = "log", matchIfMissing = true)
public class LogMailSender implements MailSender {

    @Override
    public void sendVerificationCode(String toEmail, String code, int ttlMinutes) {
        log.info("[MAIL-LOG] 注册验证码 email={} code={} ttlMinutes={}", toEmail, code, ttlMinutes);
    }
}
