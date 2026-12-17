package im.mondchat.biz.config;

import java.time.Duration;
import java.util.Locale;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.mail.*`：注册邮箱验证码发信与校验配置。
 *
 * <p>`mode=log` 时只写日志不连 SMTP；`mode=directmail` 时经 SMTP 发信。
 * SMTP 凭据缺省不阻塞启动，真发信时记录错误并向客户端返回 `503 mail_send_failed`。
 */
@ConfigurationProperties("mondchat.mail")
public record MailProperties(
        String mode,
        String host,
        Integer port,
        String username,
        String password,
        String from,
        Duration codeTtl,
        Integer codeMaxAttempts) {

    public static final String MODE_LOG = "log";
    public static final String MODE_DIRECTMAIL = "directmail";

    public MailProperties {
        mode = isBlank(mode) ? MODE_LOG : mode.trim().toLowerCase(Locale.ROOT);
        if (!MODE_LOG.equals(mode) && !MODE_DIRECTMAIL.equals(mode)) {
            throw new IllegalArgumentException("MONDCHAT_MAIL_MODE 只能是 log 或 directmail，收到：" + mode);
        }
        host = trimToEmpty(host);
        port = port == null || port <= 0 ? 465 : port;
        username = trimToEmpty(username);
        password = trimToEmpty(password);
        from = isBlank(from) ? username : from.trim();
        codeTtl = codeTtl == null || codeTtl.isNegative() || codeTtl.isZero() ? Duration.ofMinutes(5) : codeTtl;
        codeMaxAttempts = codeMaxAttempts == null || codeMaxAttempts <= 0 ? 5 : codeMaxAttempts;
    }

    public boolean smtpConfigured() {
        return !isBlank(host) && !isBlank(username) && !isBlank(password) && !isBlank(from);
    }

    @Override
    public String toString() {
        return "MailProperties[mode=" + mode + ", host=" + host + ", port=" + port
                + ", from=" + from + ", codeTtl=" + codeTtl + ", codeMaxAttempts=" + codeMaxAttempts
                + ", smtpConfigured=" + smtpConfigured() + "]";
    }

    private static String trimToEmpty(String value) {
        return value == null ? "" : value.trim();
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
