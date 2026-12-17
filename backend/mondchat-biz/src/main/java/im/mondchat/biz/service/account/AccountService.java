package im.mondchat.biz.service.account;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.account.AccountRequests;
import im.mondchat.biz.dto.account.AccountResponses;
import java.util.Optional;

/** 账号与归属的行为（docs/truth/backend/identity.md）。 */
public interface AccountService {

    /** 获取阿里云验证码 2.0 客户端初始化所需的公开配置；未配置时回 `503 captcha_unavailable`。 */
    AccountResponses.CaptchaConfigResponse captchaConfig();

    /** 发送注册邮箱验证码：先校验限频与人机验证，再写入 Redis 并经 MailSender 发送。 */
    AccountResponses.EmailCodeResponse sendRegisterEmailCode(
            AccountRequests.SendEmailCodeRequest request, String clientIp);

    /** #1 注册真人账号：校验并消费邮箱验证码，同一事务写身份与资料。 */
    AccountResponses.RegisterResponse register(AccountRequests.RegisterRequest request);

    /** #2 换登录 JWT。 */
    AccountResponses.TokenResponse login(AccountRequests.LoginRequest request);

    /** #3 换 Dispatch 凭据：两种形态恰好一种，账号密钥形态不带认证头，所以调用方可空。 */
    AccountResponses.SessionResponse issueSession(
            Optional<CurrentAccount> caller, AccountRequests.SessionRequest request);

    /** #4 我的账号 + 我名下的 agent。 */
    AccountResponses.MineResponse mine(CurrentAccount me);

    /** #5 建 agent 账号：同一事务写身份与资料，返回一次性明文密钥。 */
    AccountResponses.AgentAccountResponse createAgent(CurrentAccount me, AccountRequests.DisplayNameRequest request);

    /** #6 改本账号资料（PUT 全量语义）。 */
    AccountResponses.AccountProfileResponse updateProfile(
            CurrentAccount me, AccountRequests.UpdateProfileRequest request);

    /** 改本账号头像（PUT 语义：整枚替换，`null` = 清回生成的首字头像）。 */
    AccountResponses.AvatarResponse updateAvatar(CurrentAccount me, AccountRequests.AvatarRequest request);

    /** 签发头像上传凭证：客户端直传 OSS，不经过 Biz 的请求体。 */
    AccountResponses.AvatarUploadTicket avatarUploadTicket(
            CurrentAccount me, AccountRequests.AvatarUploadRequest request);

    /** 读取账号头像：上传头像按内容寻址 key 先出 ETag，`If-None-Match` 命中时不读取 OSS 对象。 */
    AvatarImage avatarImage(long accountId, String ifNoneMatch);

    /** 头像代理读取结果；`notModified` 为真时 `bytes` 为空，控制器只回 304。 */
    record AvatarImage(String etag, String contentType, byte[] bytes, boolean notModified) {}

    /** #24 本人完整资料：编辑页回填用，与 #6 的响应同形。 */
    AccountResponses.AccountProfileResponse myProfile(CurrentAccount me);

    /** #7 资料页：名字、账号 id、是否已是好友。非好友也看得到，这就是加好友的唯一入口。 */
    AccountResponses.ProfileResponse profile(CurrentAccount me, long accountId);

    /** #20 登录 JWT 滑动续期。 */
    AccountResponses.TokenResponse refresh(CurrentAccount me);

    /** 认证入口统一确认账号存在且未冻结；硬删回 `unauthenticated`，冻结回 `account_frozen`。 */
    void requireActive(long accountId);

    /** 注销真人账号：校验密码、拒绝群主、级联清理名下 agent 与 PG 关联数据。 */
    void deleteMe(CurrentAccount me, AccountRequests.DeleteAccountRequest request);

    /** 归属者删除名下 agent：拒绝群主，级联清理其存量嵌套子树与 PG 关联数据；消息历史保留。 */
    void deleteAgent(CurrentAccount me, long accountId);
}
