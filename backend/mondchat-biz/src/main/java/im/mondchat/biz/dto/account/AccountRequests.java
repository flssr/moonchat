package im.mondchat.biz.dto.account;

import im.mondchat.biz.service.media.ImageRules;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.util.Locale;

/**
 * #1 #2 #3 #5 #6 的请求体，校验规则见 docs/truth/backend/identity.md。
 * 入口校验只在这里做一次，之后靠类型系统流转。
 */
public final class AccountRequests {

    private static final String EMAIL_REGEX = "^[^@\\s]+@[^@\\s.]+(\\.[^@\\s.]+)+$";

    private AccountRequests() {
    }

    /** 发送注册邮箱验证码：先过阿里云人机验证，再发 6 位数字验证码。 */
    public record SendEmailCodeRequest(
            @NotBlank(message = "邮箱不能为空")
            @Size(max = 254, message = "邮箱最长 254 字符")
            @Pattern(regexp = EMAIL_REGEX, message = "邮箱格式不合法")
            String email,

            @NotBlank(message = "请先完成人机验证")
            @Size(max = 8192, message = "人机验证参数过长")
            String captchaVerifyParam) {

        public SendEmailCodeRequest {
            email = normalizeEmail(email);
            captchaVerifyParam = captchaVerifyParam == null ? null : captchaVerifyParam.trim();
        }
    }

    public record RegisterRequest(
            @NotBlank(message = "邮箱不能为空")
            @Size(max = 254, message = "邮箱最长 254 字符")
            @Pattern(regexp = EMAIL_REGEX, message = "邮箱格式不合法")
            String email,

            @NotBlank(message = "密码不能为空")
            @Size(min = 8, max = 72, message = "密码长度 8..72")
            @Pattern(regexp = ".*[^0-9].*", message = "密码不能是纯数字")
            String password,

            @NotBlank(message = "名字不能为空")
            @Size(max = 20, message = "名字最长 20 字符")
            String displayName,

            @NotBlank(message = "邮箱验证码不能为空")
            @Pattern(regexp = "^\\d{6}$", message = "邮箱验证码必须是 6 位数字")
            String emailCode) {

        /** 邮箱存 trim + 小写后的值（`account_info` 的 check 就要求这样），名字与验证码去掉首尾空白。 */
        public RegisterRequest {
            email = normalizeEmail(email);
            displayName = displayName == null ? null : displayName.trim();
            emailCode = emailCode == null ? null : emailCode.trim();
        }
    }

    public record LoginRequest(
            @NotBlank(message = "邮箱不能为空") String email,
            @NotBlank(message = "密码不能为空") String password) {

        public LoginRequest {
            email = normalizeEmail(email);
        }
    }

    /** 注销确认只收当前密码；密码错误走独立 code，不能当作登录凭据失效。 */
    public record DeleteAccountRequest(
            @NotBlank(message = "密码不能为空")
            @Size(max = 72, message = "密码最长 72 字符")
            String password) {
    }

    /** #3 的两种形态恰好一种；"恰好一种" 由服务层判，缺字段要按契约回不同的码。 */
    public record SessionRequest(Long accountId, String accountKey) {
    }

    /** #5 建 agent、#6 改名：两条路由的请求体是同一个东西（只有一个名字）。 */
    public record DisplayNameRequest(
            @NotBlank(message = "名字不能为空")
            @Size(max = 20, message = "名字最长 20 字符")
            String displayName) {

        public DisplayNameRequest {
            displayName = displayName == null ? null : displayName.trim();
        }
    }

    /**
     * #6 改资料：路由是 `PUT`，按**全量提交**语义——三个字段全部必传，不是部分更新。
     * `birthday` 用字符串 + 正则接，非法格式才会把 `field` 指回 `birthday`（直接 `LocalDate` 会走通用 400）；
     * 日历上不存在的日期（`2026-02-31`）由 service 严格解析时报 400。
     */
    public record UpdateProfileRequest(
            @NotBlank(message = "名字不能为空")
            @Size(max = 20, message = "名字最长 20 字符")
            String displayName,

            @NotBlank(message = "gender 不能为空")
            @Pattern(regexp = "male|female|other|private",
                    message = "gender 只能是 male / female / other / private")
            String gender,

            @Pattern(regexp = "^\\d{4}-\\d{2}-\\d{2}$", message = "birthday 形如 YYYY-MM-DD")
            String birthday) {

        public UpdateProfileRequest {
            displayName = displayName == null ? null : displayName.trim();
        }
    }

    /**
     * 改头像：`PUT /api/accounts/me/avatar`，整枚替换语义——`null` 就是清回客户端生成的首字头像。
     *
     * <p>正则挡住「平台内置 key（含灰度兼容旧短名）」与「本人内容寻址上传的对象 key」之外的形状；
     * 跨账号、跨类型、声明字段一致性与对象是否真的上传完成由 service 判（docs/truth/backend/media.md）。
     */
    public record AvatarRequest(
            @Pattern(regexp = "avatars/builtin/(human-[1-6]|agent-[1-3])\\.webp"
                    + "|female_0[1-3]|male_0[1-3]|agent_(blue|pink|gold)"
                    + "|avatars/\\d{1,18}/[0-9a-f]{64}\\.(jpg|png|webp)",
                    message = "avatar 只能是平台默认头像 key 或本人上传的对象 key")
            String avatar,

            @Pattern(regexp = ImageRules.SHA256_REGEX,
                    message = "content_sha256 必须是 64 位小写十六进制 SHA-256")
            String contentSha256,

            String contentType,

            @Positive(message = "size_bytes 必须大于 0")
            Long sizeBytes) {

        public AvatarRequest {
            contentSha256 = ImageRules.normalizeSha256(contentSha256);
        }

        public AvatarRequest(String avatar) {
            this(avatar, null, null, null);
        }
    }

    /**
     * 头像上传凭证：客户端先对最终字节算 SHA-256 并上报类型与字节数，后端按内容寻址 key 去重或签发一次性 PUT 地址。
     * 真正上传完（或命中去重）再调 `PUT /api/accounts/me/avatar` 确认落库。
     */
    public record AvatarUploadRequest(
            @NotBlank(message = "content_type 不能为空")
            String contentType,

            @NotNull(message = "size_bytes 不能为空")
            @Positive(message = "size_bytes 必须大于 0")
            Long sizeBytes,

            @NotBlank(message = "content_sha256 不能为空")
            @Pattern(regexp = ImageRules.SHA256_REGEX,
                    message = "content_sha256 必须是 64 位小写十六进制 SHA-256")
            String contentSha256) {

        public AvatarUploadRequest {
            contentSha256 = ImageRules.normalizeSha256(contentSha256);
        }
    }

    private static String normalizeEmail(String email) {
        return email == null ? null : email.trim().toLowerCase(Locale.ROOT);
    }
}
