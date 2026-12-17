package im.mondchat.biz.service.mail.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.MailProperties;
import im.mondchat.biz.service.mail.MailSender;
import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;
import java.time.Duration;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSenderImpl;

class MailSenderImplTest {

    @Test
    void 日志模式不触碰网络正常执行() {
        LogMailSender sender = new LogMailSender();
        sender.sendVerificationCode("dev@example.com", "654321", 5);
    }

    @Test
    void DirectMail发送中文模板且SMTP报错不泄露原始异常给客户端() throws Exception {
        MailProperties props = new MailProperties(
                "directmail",
                "smtpdm.aliyun.com",
                465,
                "noreply@mondchat.com",
                "secret-smtp",
                "noreply@mondchat.com",
                Duration.ofMinutes(5),
                5);

        AtomicReference<MimeMessage> captured = new AtomicReference<>();
        JavaMailSenderImpl fakeJavaMail = new JavaMailSenderImpl() {
            @Override
            public MimeMessage createMimeMessage() {
                return new MimeMessage(Session.getInstance(new Properties()));
            }

            @Override
            public void send(MimeMessage mimeMessage) {
                captured.set(mimeMessage);
            }
        };

        DirectMailSender sender = new DirectMailSender(props, fakeJavaMail);
        sender.sendVerificationCode("user@example.com", "839201", 5);

        MimeMessage message = captured.get();
        assertThat(message).isNotNull();
        assertThat(message.getSubject()).isEqualTo(MailSender.REGISTER_CODE_SUBJECT);
        assertThat(message.getContent().toString())
                .contains("839201")
                .contains("5 分钟内有效")
                .contains("不是你本人操作，请忽略");

        JavaMailSenderImpl failingJavaMail = new JavaMailSenderImpl() {
            @Override
            public MimeMessage createMimeMessage() {
                return new MimeMessage(Session.getInstance(new Properties()));
            }

            @Override
            public void send(MimeMessage mimeMessage) {
                throw new MailSendException("535 Authentication failed: raw smtp internal detail");
            }
        };

        DirectMailSender failingSender = new DirectMailSender(props, failingJavaMail);
        assertThatThrownBy(() -> failingSender.sendVerificationCode("user@example.com", "839201", 5))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException api = (ApiException) e;
                    assertThat(api.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(api.getCode()).isEqualTo("mail_send_failed");
                    assertThat(api.getMessage())
                            .doesNotContain("535")
                            .doesNotContain("Authentication failed")
                            .doesNotContain("raw smtp");
                });
    }

    @Test
    void DirectMail未配置SMTP时启动不崩发信返回mail_send_failed() {
        MailProperties incomplete = new MailProperties("directmail", "", 465, "", "", "", Duration.ofMinutes(5), 5);
        DirectMailSender sender = new DirectMailSender(incomplete);

        assertThatThrownBy(() -> sender.sendVerificationCode("user@example.com", "123456", 5))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException api = (ApiException) e;
                    assertThat(api.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(api.getCode()).isEqualTo("mail_send_failed");
                });
    }
}
