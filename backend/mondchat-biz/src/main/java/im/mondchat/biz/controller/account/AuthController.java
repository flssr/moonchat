package im.mondchat.biz.controller.account;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.account.AccountRequests;
import im.mondchat.biz.dto.account.AccountResponses;
import im.mondchat.biz.service.account.AccountService;
import io.swagger.v3.oas.annotations.security.SecurityRequirements;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.net.InetAddress;
import java.net.UnknownHostException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 注册验证、#1 注册、#2 登录、#20 续期：不认证的注册/登录入口 + 只认登录 JWT 的续期入口。 */
@RestController
@RequestMapping("/api/auth")
@RequiredArgsConstructor
public class AuthController {

    private final AccountService accountService;

    /** 下发人机验证公开配置（prefix / scene_id / region）；未配置 AK/SK 时回 503 captcha_unavailable。 */
    @GetMapping("/captcha-config")
    @SecurityRequirements
    public AccountResponses.CaptchaConfigResponse captchaConfig() {
        return accountService.captchaConfig();
    }

    /** 发送注册邮箱验证码：先过限频与阿里云人机验证，再发送 6 位数字验证码。 */
    @PostMapping("/email-code")
    @SecurityRequirements
    public AccountResponses.EmailCodeResponse sendEmailCode(
            @Valid @RequestBody AccountRequests.SendEmailCodeRequest request, HttpServletRequest httpRequest) {
        return accountService.sendRegisterEmailCode(request, resolveClientIp(httpRequest));
    }

    /** 注册不签发 JWT：注册与登录是两次独立请求。 */
    @PostMapping("/register")
    @SecurityRequirements
    @ResponseStatus(HttpStatus.CREATED)
    public AccountResponses.RegisterResponse register(@Valid @RequestBody AccountRequests.RegisterRequest request) {
        return accountService.register(request);
    }

    @PostMapping("/login")
    @SecurityRequirements
    public AccountResponses.TokenResponse login(@Valid @RequestBody AccountRequests.LoginRequest request) {
        return accountService.login(request);
    }

    @PostMapping("/refresh")
    public AccountResponses.TokenResponse refresh(CurrentAccount me) {
        return accountService.refresh(me);
    }

    /**
     * OpenResty appends the real client IP to X-Forwarded-For, and Docker forwarding makes the
     * direct peer a private gateway address, so trust the rightmost entry for loopback/private peers only.
     */
    static String resolveClientIp(HttpServletRequest request) {
        String remote = request.getRemoteAddr();
        if (isTrustedProxy(remote)) {
            String forwarded = request.getHeader("X-Forwarded-For");
            if (forwarded != null && !forwarded.isBlank()) {
                String[] parts = forwarded.split(",");
                for (int i = parts.length - 1; i >= 0; i--) {
                    String candidate = parts[i].trim();
                    if (!candidate.isEmpty()) {
                        return candidate;
                    }
                }
            }
        }
        return remote == null || remote.isBlank() ? "unknown" : remote;
    }

    private static boolean isTrustedProxy(String remote) {
        if (remote == null || remote.isBlank() || !isIpLiteral(remote)) {
            return false;
        }
        try {
            InetAddress address = InetAddress.getByName(remote);
            if (address.isLoopbackAddress() || address.isSiteLocalAddress() || address.isLinkLocalAddress()) {
                return true;
            }
            byte[] bytes = address.getAddress();
            // Java's site-local predicate omits IPv6 unique local addresses (fc00::/7).
            return bytes.length == 16 && (bytes[0] & 0xFE) == 0xFC;
        } catch (UnknownHostException e) {
            return false;
        }
    }

    // Skip DNS lookup for non-literal remote addresses.
    private static boolean isIpLiteral(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            boolean allowed = (c >= '0' && c <= '9')
                    || (c >= 'a' && c <= 'f')
                    || (c >= 'A' && c <= 'F')
                    || c == '.'
                    || c == ':'
                    || c == '%';
            if (!allowed) {
                return false;
            }
        }
        return true;
    }
}
