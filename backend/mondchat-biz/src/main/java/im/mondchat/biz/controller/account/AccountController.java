package im.mondchat.biz.controller.account;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.account.AccountRequests;
import im.mondchat.biz.dto.account.AccountResponses;
import im.mondchat.biz.service.account.AccountService;
import im.mondchat.biz.service.media.ObjectStorage;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** #4 我的账号 + 我名下的 agent（切账号入口的数据源），#6 改本账号名字，#7 资料页。 */
@RestController
@RequestMapping("/api/accounts")
@RequiredArgsConstructor
public class AccountController {

    private final AccountService accountService;

    @GetMapping("/mine")
    public AccountResponses.MineResponse mine(CurrentAccount me) {
        return accountService.mine(me);
    }

    @GetMapping("/me")
    public AccountResponses.AccountProfileResponse myProfile(CurrentAccount me) {
        return accountService.myProfile(me);
    }

    /** `PUT` 是全量提交语义：三个字段都必传（契约 §4.3），不是部分更新。 */
    @PutMapping("/me")
    public AccountResponses.AccountProfileResponse updateProfile(CurrentAccount me,
            @Valid @RequestBody AccountRequests.UpdateProfileRequest request) {
        return accountService.updateProfile(me, request);
    }

    /** 头像单独一条路由：资料保存是全量 `PUT`，把头像塞进去会让选头像顺带提交昵称。 */
    @PutMapping("/me/avatar")
    public AccountResponses.AvatarResponse updateAvatar(CurrentAccount me,
            @Valid @RequestBody AccountRequests.AvatarRequest request) {
        return accountService.updateAvatar(me, request);
    }

    /** 上传凭证：客户端拿到一次性 PUT 地址后直传私有桶，成功后把 object_key 交给上面的路由。 */
    @PostMapping("/me/avatar/upload-ticket")
    public AccountResponses.AvatarUploadTicket avatarUploadTicket(CurrentAccount me,
            @Valid @RequestBody AccountRequests.AvatarUploadRequest request) {
        return accountService.avatarUploadTicket(me, request);
    }

    /** 头像读取：登录账号都能看资料页，因此这里只校验调用方已认证，不额外判好友。 */
    @GetMapping("/{accountId}/avatar")
    public ResponseEntity<byte[]> avatar(CurrentAccount me, @PathVariable("accountId") long accountId,
            HttpServletRequest request) {
        ObjectStorage.StoredFile file = accountService.avatarImage(accountId);
        String etag = contentEtag(file.bytes());
        String version = request.getParameter("v");
        CacheControl cacheControl = version != null && !version.isBlank()
                ? CacheControl.maxAge(Duration.ofDays(365)).cachePrivate().immutable()
                : CacheControl.maxAge(Duration.ofHours(1)).cachePrivate();
        if (matchesEtag(request.getHeader(HttpHeaders.IF_NONE_MATCH), etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .eTag(etag)
                    .cacheControl(cacheControl)
                    .build();
        }
        MediaType type = file.contentType() == null || file.contentType().isBlank()
                ? MediaType.APPLICATION_OCTET_STREAM
                : MediaType.parseMediaType(file.contentType());
        return ResponseEntity.ok()
                .contentType(type)
                .eTag(etag)
                .cacheControl(cacheControl)
                .header(HttpHeaders.CONTENT_LENGTH, Long.toString(file.bytes().length))
                .body(file.bytes());
    }

    private static String contentEtag(byte[] bytes) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(bytes);
            return "\"" + HexFormat.of().formatHex(hash) + "\"";
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static boolean matchesEtag(String ifNoneMatch, String etag) {
        if (ifNoneMatch == null || ifNoneMatch.isBlank()) {
            return false;
        }
        String target = etag.replace("\"", "");
        for (String part : ifNoneMatch.split(",")) {
            String trimmed = part.trim();
            if ("*".equals(trimmed)) {
                return true;
            }
            if (trimmed.startsWith("W/")) {
                trimmed = trimmed.substring(2).trim();
            }
            if (target.equals(trimmed.replace("\"", ""))) {
                return true;
            }
        }
        return false;
    }

    /** 硬删真人账号及其名下 agent 与 PG 关联数据。 */
    @DeleteMapping("/me")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteMe(CurrentAccount me,
            @Valid @RequestBody AccountRequests.DeleteAccountRequest request) {
        accountService.deleteMe(me, request);
    }

    @GetMapping("/{accountId}")
    public AccountResponses.ProfileResponse profile(CurrentAccount me,
            @PathVariable("accountId") long accountId) {
        return accountService.profile(me, accountId);
    }
}
