package im.mondchat.biz.service.mail;

/**
 * 邮件发送抽象：按 `MONDCHAT_MAIL_MODE` 选择 `log`（仅打日志）或 `directmail`（阿里云 DirectMail SMTP）。
 */
public interface MailSender {

    String REGISTER_CODE_SUBJECT = "【MondChat】注册验证码";

    /** 发送注册邮箱验证码；失败时在服务端记日志并抛出 `ApiException.mailSendFailed()`，不透传原始 SMTP 错误。 */
    void sendVerificationCode(String toEmail, String code, int ttlMinutes);

    /** 简洁中文验证码正文模板：含验证码、有效期与非本人忽略提示。 */
    static String renderRegisterCodeBody(String code, int ttlMinutes) {
        return "你好，\n\n"
                + "你的 MondChat 注册验证码为：" + code + "\n\n"
                + "验证码 " + ttlMinutes + " 分钟内有效，请勿向他人泄露。\n"
                + "如果不是你本人操作，请忽略此邮件。\n";
    }
}
