package im.mondchat.biz.service.mail.impl;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.MailProperties;
import im.mondchat.biz.service.mail.MailSender;
import jakarta.mail.internet.MimeMessage;
import java.nio.charset.StandardCharsets;
import java.util.Properties;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;

/**
 * 阿里云邮件推送 DirectMail SMTP 发信实现（`MONDCHAT_MAIL_MODE=directmail`）。
 *
 * <p>SMTP 凭据缺省不阻塞启动；发送失败时只把原始异常记录在服务端日志，向客户端返回统一的 `503 mail_send_failed`。
 */
@Slf4j
@Service
@ConditionalOnProperty(name = "mondchat.mail.mode", havingValue = "directmail")
public class DirectMailSender implements MailSender {

    private static final String SMTP_TIMEOUT_MS = "5000";

    private final MailProperties properties;
    private final JavaMailSender javaMailSender;

    @Autowired
    public DirectMailSender(MailProperties properties) {
        this(properties, buildJavaMailSender(properties));
    }

    DirectMailSender(MailProperties properties, JavaMailSender javaMailSender) {
        this.properties = properties;
        this.javaMailSender = javaMailSender;
    }

    @Override
    public void sendVerificationCode(String toEmail, String code, int ttlMinutes) {
        if (!properties.smtpConfigured() || javaMailSender == null) {
            log.error("DirectMail SMTP 未完成配置，无法向 {} 发送验证码邮件", toEmail);
            throw ApiException.mailSendFailed();
        }
        try {
            MimeMessage message = javaMailSender.createMimeMessage();
            MimeMessageHelper helper = new MimeMessageHelper(message, false, StandardCharsets.UTF_8.name());
            helper.setFrom(properties.from());
            helper.setTo(toEmail);
            helper.setSubject(REGISTER_CODE_SUBJECT);
            helper.setText(MailSender.renderRegisterCodeBody(code, ttlMinutes), false);
            javaMailSender.send(message);
        } catch (Exception e) {
            // 不记录验证码与 SMTP 密码，也不向客户端暴露原始 SMTP 报错。
            log.error(
                    "DirectMail 发送注册验证码邮件失败：email={} host={} port={}",
                    toEmail,
                    properties.host(),
                    properties.port(),
                    e);
            throw ApiException.mailSendFailed();
        }
    }

    private static JavaMailSender buildJavaMailSender(MailProperties properties) {
        if (!properties.smtpConfigured()) {
            return null;
        }
        JavaMailSenderImpl sender = new JavaMailSenderImpl();
        sender.setHost(properties.host());
        sender.setPort(properties.port());
        sender.setUsername(properties.username());
        sender.setPassword(properties.password());
        sender.setDefaultEncoding(StandardCharsets.UTF_8.name());

        Properties props = sender.getJavaMailProperties();
        props.put("mail.transport.protocol", "smtp");
        props.put("mail.smtp.auth", "true");
        props.put("mail.smtp.connectiontimeout", SMTP_TIMEOUT_MS);
        props.put("mail.smtp.timeout", SMTP_TIMEOUT_MS);
        props.put("mail.smtp.writetimeout", SMTP_TIMEOUT_MS);
        if (properties.port() == 465) {
            props.put("mail.smtp.ssl.enable", "true");
            props.put("mail.smtp.ssl.checkserveridentity", "true");
        } else if (properties.port() == 587) {
            props.put("mail.smtp.starttls.enable", "true");
            props.put("mail.smtp.starttls.required", "true");
        } else {
            props.put("mail.smtp.starttls.enable", "true");
        }
        return sender;
    }
}
