package im.mondchat.biz.service.account.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.account.AccountRequests;
import im.mondchat.biz.dto.account.AccountResponses;
import im.mondchat.biz.entity.Account;
import im.mondchat.biz.entity.AccountConversationState;
import im.mondchat.biz.entity.AccountInfo;
import im.mondchat.biz.entity.AccountRoom;
import im.mondchat.biz.entity.Blocklist;
import im.mondchat.biz.entity.Friendship;
import im.mondchat.biz.entity.FriendshipReverse;
import im.mondchat.biz.entity.RoomInfo;
import im.mondchat.biz.entity.RoomJoinRequest;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.account.AccountMapper;
import im.mondchat.biz.mapper.blocklist.BlocklistMapper;
import im.mondchat.biz.mapper.friendship.FriendshipMapper;
import im.mondchat.biz.mapper.friendship.FriendshipReverseMapper;
import im.mondchat.biz.mapper.message.AccountConversationStateMapper;
import im.mondchat.biz.mapper.room.AccountRoomMapper;
import im.mondchat.biz.mapper.room.RoomInfoMapper;
import im.mondchat.biz.mapper.room.RoomJoinRequestMapper;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.account.AccountKeyService;
import im.mondchat.biz.service.account.AccountLockService;
import im.mondchat.biz.service.account.AccountService;
import im.mondchat.biz.service.account.CredentialHasher;
import im.mondchat.biz.service.account.EmailVerificationCodeService;
import im.mondchat.biz.service.auth.LoginTokenService;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.captcha.CaptchaVerifier;
import im.mondchat.biz.service.friendship.FriendshipService;
import im.mondchat.biz.service.limiter.AccountDeletionRateLimiter;
import im.mondchat.biz.service.limiter.AccountProfileRateLimiter;
import im.mondchat.biz.service.limiter.EmailCodeRateLimiter;
import im.mondchat.biz.service.limiter.MediaUploadRateLimiter;
import im.mondchat.biz.service.mail.MailSender;
import im.mondchat.biz.service.media.ImageRules;
import im.mondchat.biz.service.media.MediaEtags;
import im.mondchat.biz.service.media.ObjectStorage;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Slf4j
@Service
@RequiredArgsConstructor
public class AccountServiceImpl implements AccountService {

    private static final String HUMAN = "human";
    private static final String AGENT = "agent";
    private static final String FROZEN = "frozen";
    /** Per-human agent cap; the owner row lock makes counting and inserting serialized. */
    private static final int MAX_AGENTS_PER_HUMAN = 4;

    private final AccountMapper accountMapper;
    private final AccountInfoMapper accountInfoMapper;
    private final CredentialHasher hasher;
    private final AccountKeyService accountKeys;
    private final FriendshipService friendships;
    private final LoginTokenService loginTokens;
    private final DispatchProperties dispatchProperties;
    private final AccountLockService accountLocks;
    private final AccountDeletionRateLimiter deletionRateLimiter;
    private final AccountProfileRateLimiter accountProfileRateLimiter;
    private final MediaUploadRateLimiter mediaUploadRateLimiter;
    private final FriendshipMapper friendshipMapper;
    private final FriendshipReverseMapper friendshipReverseMapper;
    private final BlocklistMapper blocklistMapper;
    private final RoomInfoMapper roomInfoMapper;
    private final RoomMemberMapper roomMemberMapper;
    private final RoomJoinRequestMapper roomJoinRequestMapper;
    private final AccountRoomMapper accountRoomMapper;
    private final AccountConversationStateMapper conversationStateMapper;
    private final AuthzCache authzCache;
    private final ObjectStorage objectStorage;
    private final CaptchaVerifier captchaVerifier;
    private final MailSender mailSender;
    private final EmailCodeRateLimiter emailCodeRateLimiter;
    private final EmailVerificationCodeService emailVerificationCodes;

    @Override
    public AccountResponses.CaptchaConfigResponse captchaConfig() {
        CaptchaVerifier.ClientConfig config = captchaVerifier.clientConfig();
        return new AccountResponses.CaptchaConfigResponse(config.prefix(), config.sceneId(), config.region());
    }

    /** 发送注册邮箱验证码：IP 限频 -> 邮箱预检 -> 阿里云人机验证 -> 邮箱占用检查 -> 占槽并写 Redis -> 发信。 */
    @Override
    public AccountResponses.EmailCodeResponse sendRegisterEmailCode(
            AccountRequests.SendEmailCodeRequest request, String clientIp) {
        emailCodeRateLimiter.checkIp(clientIp);
        emailCodeRateLimiter.ensureEmailNotLimited(request.email());
        captchaVerifier.verify(request.captchaVerifyParam());
        if (accountInfoMapper.selectCount(
                        new LambdaQueryWrapper<AccountInfo>().eq(AccountInfo::getEmail, request.email()))
                > 0) {
            throw ApiException.conflict("这个邮箱已经注册过");
        }
        emailCodeRateLimiter.acquireEmailSlot(request.email());
        String code = emailVerificationCodes.issueRegisterCode(request.email());
        int ttlSeconds = emailVerificationCodes.ttlSeconds();
        int ttlMinutes = Math.max(1, (ttlSeconds + 59) / 60);
        try {
            mailSender.sendVerificationCode(request.email(), code, ttlMinutes);
        } catch (RuntimeException e) {
            emailVerificationCodes.revokeRegisterCode(request.email());
            emailCodeRateLimiter.releaseCooldown(request.email());
            throw e;
        }
        return new AccountResponses.EmailCodeResponse(ttlSeconds, emailCodeRateLimiter.cooldownSeconds());
    }

    /** 先原子校验并消费注册邮箱验证码，再在同一事务写 `account` 与 `account_info`（docs/truth/backend/identity.md）。 */
    @Override
    @Transactional
    public AccountResponses.RegisterResponse register(AccountRequests.RegisterRequest request) {
        emailVerificationCodes.verifyAndConsumeRegisterCode(request.email(), request.emailCode());
        if (accountInfoMapper.selectCount(
                        new LambdaQueryWrapper<AccountInfo>().eq(AccountInfo::getEmail, request.email()))
                > 0) {
            throw ApiException.conflict("这个邮箱已经注册过");
        }

        Account account = createAccount(
                HUMAN, null, request.email(), request.displayName(), hasher.hashPassword(request.password()));
        return new AccountResponses.RegisterResponse(account.getId(), request.displayName(), HUMAN);
    }

    /**
     * agent 账号与真人账号同构，只多一个不可转移的归属者（docs/truth/backend/identity.md）；
     * 明文密钥只在这个响应里出现一次，库里只有它的确定性哈希。
     */
    @Override
    @Transactional
    public AccountResponses.AgentAccountResponse createAgent(
            CurrentAccount me, AccountRequests.DisplayNameRequest request) {
        Account owner = accountLocks.require(me.accountId());
        if (me.source() == CurrentAccount.Source.AGENT || !HUMAN.equals(owner.getType())) {
            throw ApiException.forbidden("agent 不能再建 agent");
        }
        long agentCount = accountMapper.selectCount(new LambdaQueryWrapper<Account>()
                .eq(Account::getOwnerAccountId, owner.getId())
                .eq(Account::getType, AGENT));
        if (agentCount >= MAX_AGENTS_PER_HUMAN) {
            throw ApiException.agentLimitReached();
        }
        String accountKey = UUID.randomUUID().toString();
        Account account =
                createAccount(AGENT, owner.getId(), null, request.displayName(), hasher.hashAccountKey(accountKey));
        // 新 agent 自带一枚默认 agent 头像：按账号 id 在三张里轮换，号段固定所以结果稳定；
        // 不落一枚的话，列表与资料页只剩客户端按 id 生成的首字头像（issue #10）。
        String avatar =
                ImageRules.AGENT_BUILTIN_AVATARS.get((int) (account.getId() % ImageRules.AGENT_BUILTIN_AVATARS.size()));
        accountInfoMapper.update(
                null,
                new LambdaUpdateWrapper<AccountInfo>()
                        .eq(AccountInfo::getAccountId, account.getId())
                        .set(AccountInfo::getAvatar, avatar));
        // 归属者与这个 agent 创建即好友：同一事务写入
        friendships.createAccepted(owner.getId(), account.getId());
        return new AccountResponses.AgentAccountResponse(account.getId(), request.displayName(), accountKey);
    }

    /** 注销是硬删：先锁真人身份行并校验密码，群主直接拒绝；名下 agent、关系、群成员与镜像同事务清理。 */
    @Override
    @Transactional
    public void deleteMe(CurrentAccount me, AccountRequests.DeleteAccountRequest request) {
        deletionRateLimiter.check(me.accountId());
        Account account = accountLocks.lock(me.accountId());
        if (account == null) {
            throw ApiException.unauthenticated();
        }
        if (!HUMAN.equals(account.getType())) {
            throw ApiException.forbidden("agent 账号不能注销");
        }
        AccountInfo info = accountInfoMapper.selectById(me.accountId());
        if (info == null || !hasher.matchesPassword(request.password(), info.getCredentialHash())) {
            throw ApiException.invalidPassword();
        }
        List<Long> accountIds = lockAccountTree(me.accountId());
        deleteAccountRows(accountIds);
        authzCache.evictAccountAfterCommit(accountIds);
        log.info("账号注销：accountId={} deletedAccountIds={}", me.accountId(), accountIds);
    }

    /**
     * 归属者删除名下 agent：目标必须是直接归属的 agent；存量嵌套 agent 一并硬删。
     * 没有密码确认和限频——归属关系本身就是授权（docs/truth/backend/identity.md）。
     */
    @Override
    @Transactional
    public void deleteAgent(CurrentAccount me, long accountId) {
        Account owner = accountLocks.require(me.accountId());
        if (me.source() == CurrentAccount.Source.AGENT || !HUMAN.equals(owner.getType())) {
            throw ApiException.forbidden("agent 账号不能删除账号");
        }
        Account agent = accountMapper.selectById(accountId);
        if (agent == null) {
            throw ApiException.notFound("账号不存在");
        }
        if (!AGENT.equals(agent.getType()) || !Objects.equals(agent.getOwnerAccountId(), owner.getId())) {
            throw ApiException.forbidden("这个账号不在你名下");
        }
        List<Long> accountIds = lockAccountTree(accountId);
        deleteAccountRows(accountIds);
        authzCache.evictAccountAfterCommit(accountIds);
        log.info("删除 agent：accountId={} deletedAccountIds={}", me.accountId(), accountIds);
    }

    /** 账号不存在与密码错误返回同一个码，不给账号枚举留信号。 */
    @Override
    public AccountResponses.TokenResponse login(AccountRequests.LoginRequest request) {
        AccountInfo info = accountInfoMapper.selectOne(
                new LambdaQueryWrapper<AccountInfo>().eq(AccountInfo::getEmail, request.email()));
        if (info == null || !hasher.matchesPassword(request.password(), info.getCredentialHash())) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(info.getStatus())) {
            throw ApiException.accountFrozen();
        }
        Account account = accountMapper.selectById(info.getAccountId());
        if (account == null) {
            throw ApiException.unauthenticated();
        }
        return tokenResponse(account.getId(), account.getType(), info.getDisplayName(), info.getAvatar());
    }

    /** 归属关系本身就是授权：没有授权表，也没有临时凭据。账号密钥形态只换密钥所属账号的凭据。 */
    @Override
    @Transactional
    public AccountResponses.SessionResponse issueSession(
            Optional<CurrentAccount> caller, AccountRequests.SessionRequest request) {
        boolean keyShape = request.accountKey() != null;
        boolean idShape = request.accountId() != null;
        // 无主体、两种都给、或密钥形态却带了认证头：都不是契约里的两种形态（§3.3）
        if (keyShape == idShape || (keyShape && caller.isPresent())) {
            throw ApiException.validationFailed(
                    keyShape ? "account_key" : "account_id",
                    keyShape ? "account_key 与 account_id 只能给一个" : "account_id 不能为空");
        }

        Account account;
        if (keyShape) {
            account = accountLocks.require(accountKeys.authenticate(request.accountKey()));
        } else {
            CurrentAccount owner = caller.orElseThrow(ApiException::unauthenticated);
            accountLocks.lockAll(List.of(owner.accountId(), request.accountId()));
            AccountInfo ownerInfo = accountInfoMapper.selectById(owner.accountId());
            if (ownerInfo == null) {
                throw ApiException.unauthenticated();
            }
            if (FROZEN.equals(ownerInfo.getStatus())) {
                throw ApiException.accountFrozen();
            }
            account = ownedAccount(owner, request.accountId());
        }
        AccountInfo info = accountInfoMapper.selectById(account.getId());
        if (info == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(info.getStatus())) {
            throw ApiException.accountFrozen();
        }
        // Dispatch 的 /im 只认登录 JWT；agent 密钥形态也签发带 source=agent 的 JWT，避免被当成 owner。
        LoginTokenService.Issued dispatchToken =
                keyShape ? loginTokens.issueAgent(account.getId()) : loginTokens.issue(account.getId());
        LoginTokenService.Issued loginToken = keyShape ? null : dispatchToken;
        return new AccountResponses.SessionResponse(
                account.getId(),
                info.getDisplayName(),
                account.getType(),
                info.getAvatar(),
                loginToken == null ? null : loginToken.token(),
                loginToken == null ? null : loginToken.expiresAt(),
                new AccountResponses.SessionResponse.Dispatch(dispatchProperties.gatewayUrl(), dispatchToken.token()),
                dispatchToken.expiresAt());
    }

    /** 资料全量提交（`PUT`）：三列一次写。 */
    @Override
    @Transactional
    public AccountResponses.AccountProfileResponse updateProfile(
            CurrentAccount me, AccountRequests.UpdateProfileRequest request) {
        accountLocks.require(me.accountId());
        AccountInfo info = accountInfoMapper.selectById(me.accountId());
        if (info == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(info.getStatus())) {
            throw ApiException.accountFrozen();
        }
        LocalDate birthday = parseBirthday(request.birthday());

        OffsetDateTime now = OffsetDateTime.now();
        // birthday 清空时必须显式写 null：updateById 会跳过 null 字段，清生日就失效了
        accountInfoMapper.update(
                null,
                new LambdaUpdateWrapper<AccountInfo>()
                        .eq(AccountInfo::getAccountId, me.accountId())
                        .set(AccountInfo::getDisplayName, request.displayName())
                        .set(AccountInfo::getGender, request.gender())
                        .set(AccountInfo::getBirthday, birthday)
                        .set(AccountInfo::getUpdatedAt, now));

        return new AccountResponses.AccountProfileResponse(
                me.accountId(), request.displayName(), request.gender(), birthday, info.getAvatar(), now.toInstant());
    }

    /** #24 只读自己那一行：不碰 `account` 表、不查好友关系。 */
    @Override
    public AccountResponses.AccountProfileResponse myProfile(CurrentAccount me) {
        AccountInfo info = accountInfoMapper.selectById(me.accountId());
        if (info == null) {
            throw ApiException.unauthenticated();
        }
        return new AccountResponses.AccountProfileResponse(
                info.getAccountId(),
                info.getDisplayName(),
                info.getGender(),
                info.getBirthday(),
                info.getAvatar(),
                info.getUpdatedAt().toInstant());
    }

    /**
     * Replaces the avatar; {@code null} clears it back to the generated initial avatar.
     * Built-in keys are isolated by account type; uploaded keys only need to belong to the caller and be fully uploaded.
     */
    @Override
    @Transactional
    public AccountResponses.AvatarResponse updateAvatar(CurrentAccount me, AccountRequests.AvatarRequest request) {
        Account account = accountLocks.require(me.accountId());
        AccountInfo info = accountInfoMapper.selectById(me.accountId());
        if (info == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(info.getStatus())) {
            throw ApiException.accountFrozen();
        }
        String avatar = ImageRules.normalizeBuiltinAvatar(request.avatar());
        if (avatar == null || ImageRules.isBuiltinAvatar(avatar)) {
            if (request.contentSha256() != null || request.contentType() != null || request.sizeBytes() != null) {
                throw ApiException.validationFailed("avatar", "默认头像或清空头像不能携带上传校验字段");
            }
            if (avatar != null) {
                List<String> allowed = AGENT.equals(account.getType())
                        ? ImageRules.AGENT_BUILTIN_AVATARS
                        : ImageRules.HUMAN_BUILTIN_AVATARS;
                if (!allowed.contains(avatar)) {
                    throw ApiException.validationFailed(
                            "avatar", AGENT.equals(account.getType()) ? "agent 只能用 agent 的默认头像" : "真人只能用真人的默认头像");
                }
            }
        } else {
            ImageRules.AvatarKey key = ImageRules.avatarKey(avatar, me.accountId());
            if (key == null) {
                throw ApiException.validationFailed("avatar", "头像只能使用本人上传的对象");
            }
            requireUploadedAvatar(key, request);
        }
        String previous = info.getAvatar();
        // avatar 是可空列，清空时必须显式写 null：updateById 会跳过 null 字段
        accountInfoMapper.update(
                null,
                new LambdaUpdateWrapper<AccountInfo>()
                        .eq(AccountInfo::getAccountId, me.accountId())
                        .set(AccountInfo::getAvatar, avatar)
                        .set(AccountInfo::getUpdatedAt, OffsetDateTime.now()));
        // 旧上传头像只在没有任何记录引用时于事务提交后清理；平台内置对象永不删除。
        if (previous != null && !previous.equals(avatar) && ImageRules.isUploadedAvatar(previous)) {
            deleteAvatarIfUnreferencedAfterCommit(previous);
        }
        return new AccountResponses.AvatarResponse(avatar);
    }

    /** 预签名 PUT：对象 key 按账号与 SHA-256 内容寻址，HEAD 命中且元数据一致直接复用。 */
    @Override
    public AccountResponses.AvatarUploadTicket avatarUploadTicket(
            CurrentAccount me, AccountRequests.AvatarUploadRequest request) {
        mediaUploadRateLimiter.check(me.accountId());
        accountLocks.require(me.accountId());
        ImageRules.requireAvatar(request.contentType(), request.sizeBytes());
        String key = ImageRules.avatarObjectKey(me.accountId(), request.contentSha256(), request.contentType());
        ObjectStorage.StoredObject existing = objectStorage.head(key);
        if (ImageRules.matchesDeclared(existing, request.contentType(), request.sizeBytes())) {
            return new AccountResponses.AvatarUploadTicket(null, key, null, true);
        }
        ObjectStorage.PresignedUpload upload = objectStorage.presignPut(key, request.contentType());
        return new AccountResponses.AvatarUploadTicket(upload.url(), key, upload.expiresAt(), false);
    }

    /** 头像代理读取：上传头像先由内容寻址 key 得到 ETag，条件命中时完全跳过 OSS 读取。 */
    @Override
    public AvatarImage avatarImage(long accountId, String ifNoneMatch) {
        AccountInfo info = accountInfoMapper.selectById(accountId);
        if (info == null) {
            throw ApiException.notFound("账号不存在");
        }
        String key = ImageRules.resolveAvatarObjectKey(info.getAvatar(), accountId);
        if (key == null) {
            throw ApiException.notFound("头像不存在");
        }
        // 上传头像的 key 已含内容 SHA-256；内置头像不是内容寻址，只能读字节后再算。
        ImageRules.AvatarKey uploaded = ImageRules.avatarKey(key, accountId);
        String etag = uploaded == null ? null : MediaEtags.ofSha256(uploaded.sha256());
        if (etag != null && MediaEtags.matches(ifNoneMatch, etag)) {
            return new AvatarImage(etag, null, null, true);
        }
        ObjectStorage.StoredFile file = objectStorage.read(key, ImageRules.AVATAR_MAX_BYTES);
        if (file == null) {
            throw ApiException.notFound("头像不存在");
        }
        if (etag == null) {
            etag = MediaEtags.ofContent(file.bytes());
        }
        return new AvatarImage(etag, file.contentType(), file.bytes(), false);
    }

    /** 上传完成确认：对象必须存在、大小在头像上限内，且与 key 及声明的 SHA-256/类型/大小一致。 */
    private void requireUploadedAvatar(ImageRules.AvatarKey key, AccountRequests.AvatarRequest request) {
        if (request.contentSha256() != null && !request.contentSha256().equals(key.sha256())) {
            throw ApiException.validationFailed("content_sha256", "avatar 与 content_sha256 不匹配");
        }
        String expected = ImageRules.contentTypeOfExtension(key.extension());
        if (request.contentType() != null && !expected.equalsIgnoreCase(request.contentType())) {
            throw ApiException.unsupportedImageType("头像类型与扩展名不一致");
        }
        ObjectStorage.StoredObject meta = objectStorage.head(key.key());
        if (meta == null) {
            throw ApiException.uploadNotReady("头像还没上传完成，请重试");
        }
        if (meta.sizeBytes() <= 0) {
            deleteAvatarIfUnreferenced(key.key());
            throw ApiException.validationFailed("avatar", "头像文件为空");
        }
        if (meta.sizeBytes() > ImageRules.AVATAR_MAX_BYTES) {
            deleteAvatarIfUnreferenced(key.key());
            throw ApiException.fileTooLarge("头像不能超过 2MB");
        }
        if (request.sizeBytes() != null && meta.sizeBytes() != request.sizeBytes()) {
            deleteAvatarIfUnreferenced(key.key());
            throw ApiException.validationFailed("size_bytes", "对象大小与声明不一致");
        }
        if (meta.contentType() == null
                || meta.contentType().isBlank()
                || !meta.contentType().equalsIgnoreCase(expected)) {
            deleteAvatarIfUnreferenced(key.key());
            throw ApiException.unsupportedImageType("头像类型与扩展名不一致");
        }
        // 去重不能只信客户端声明的 SHA-256：从 OSS 读回内容重算一次，防止拿别人的 key 顶替。
        ObjectStorage.StoredFile file = objectStorage.read(key.key(), ImageRules.AVATAR_MAX_BYTES);
        if (file == null) {
            throw ApiException.uploadNotReady("头像还没上传完成，请重试");
        }
        if (!ImageRules.sha256Hex(file.bytes()).equals(key.sha256())) {
            deleteAvatarIfUnreferenced(key.key());
            throw ApiException.contentMismatch("头像内容与声明的 SHA-256 不一致");
        }
    }

    private void deleteAvatarIfUnreferencedAfterCommit(String key) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    deleteAvatarIfUnreferenced(key);
                }
            });
        } else {
            deleteAvatarIfUnreferenced(key);
        }
    }

    private void deleteAvatarIfUnreferenced(String key) {
        if (key == null || ImageRules.isBuiltinAvatar(key) || !ImageRules.isUploadedAvatar(key)) {
            return;
        }
        long refs =
                accountInfoMapper.selectCount(new LambdaQueryWrapper<AccountInfo>().eq(AccountInfo::getAvatar, key));
        if (refs == 0) {
            objectStorage.delete(key);
        }
    }

    /** 正则只挡形状：日历上不存在的日期与未来日期都在这里挡，`field` 始终指回 `birthday`。 */
    private static LocalDate parseBirthday(String birthday) {
        if (birthday == null) {
            return null;
        }
        LocalDate parsed;
        try {
            parsed = LocalDate.parse(birthday);
        } catch (DateTimeParseException e) {
            throw ApiException.validationFailed("birthday", "birthday 不是合法日期");
        }
        if (parsed.isAfter(LocalDate.now())) {
            throw ApiException.validationFailed("birthday", "生日不能晚于今天");
        }
        return parsed;
    }

    /** 资料页只返回名字、账号 id、头像与是否已是好友；`type`、`email`、归属与时间列一概不出门。 */
    @Override
    public AccountResponses.ProfileResponse profile(CurrentAccount me, long accountId) {
        accountProfileRateLimiter.check(me.accountId());
        AccountInfo info = accountInfoMapper.selectById(accountId);
        if (info == null) {
            throw ApiException.notFound("账号不存在");
        }
        return new AccountResponses.ProfileResponse(
                accountId, info.getDisplayName(), info.getAvatar(), friendships.areFriends(me.accountId(), accountId));
    }

    /** 自己排第一，名下的 agent 按创建时间升序。 */
    @Override
    public AccountResponses.MineResponse mine(CurrentAccount me) {
        long meId = me.accountId();
        List<Account> accounts = accountMapper.selectList(new LambdaQueryWrapper<Account>()
                .eq(Account::getId, meId)
                .or()
                .eq(Account::getOwnerAccountId, meId)
                .orderByAsc(Account::getCreatedAt));

        Map<Long, AccountInfo> infos = accountInfoMapper
                .selectList(new LambdaQueryWrapper<AccountInfo>()
                        .in(
                                AccountInfo::getAccountId,
                                accounts.stream().map(Account::getId).toList()))
                .stream()
                .collect(Collectors.toMap(AccountInfo::getAccountId, info -> info));

        List<AccountResponses.AccountSummary> items = new ArrayList<>(accounts.size());
        accounts.stream()
                .filter(account -> account.getId() == meId)
                .forEach(account -> items.add(summary(account, infos)));
        accounts.stream()
                .filter(account -> account.getId() != meId)
                .forEach(account -> items.add(summary(account, infos)));
        return new AccountResponses.MineResponse(items);
    }

    /** 只换登录凭据；无状态，不写 PG。 */
    @Override
    public AccountResponses.TokenResponse refresh(CurrentAccount me) {
        Account account = accountMapper.selectById(me.accountId());
        if (account == null) {
            throw ApiException.unauthenticated();
        }
        AccountInfo info = accountInfoMapper.selectById(account.getId());
        if (info == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(info.getStatus())) {
            throw ApiException.accountFrozen();
        }
        return tokenResponse(
                account.getId(),
                account.getType(),
                info.getDisplayName(),
                info.getAvatar(),
                me.source() == CurrentAccount.Source.AGENT);
    }

    @Override
    public void requireActive(long accountId) {
        AccountInfo info = accountInfoMapper.selectById(accountId);
        if (info == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(info.getStatus())) {
            throw ApiException.accountFrozen();
        }
    }

    /** 收集并锁住以 `rootId` 为根的整棵账号树：父账号先锁，再查并立即锁住子账号。 */
    private List<Long> lockAccountTree(long rootId) {
        Set<Long> accountIdSet = new LinkedHashSet<>();
        accountIdSet.add(rootId);
        List<Long> accountIds = new ArrayList<>(accountIdSet);
        for (int i = 0; i < accountIds.size(); i++) {
            long parentId = accountIds.get(i);
            accountLocks.require(parentId);
            List<Account> children = accountMapper.selectList(
                    new LambdaQueryWrapper<Account>().eq(Account::getOwnerAccountId, parentId));
            for (Account child : children) {
                accountLocks.require(child.getId());
                if (accountIdSet.add(child.getId())) {
                    accountIds.add(child.getId());
                }
            }
        }
        return accountIds;
    }

    /** 硬删账号树与 PG 关联数据；消息历史保留。只要有账号仍是群主就整体拒绝。 */
    private void deleteAccountRows(List<Long> accountIds) {
        if (roomInfoMapper.selectCount(new LambdaQueryWrapper<RoomInfo>().in(RoomInfo::getOwnerAccountId, accountIds))
                > 0) {
            throw ApiException.ownerCannotDeleteAccount();
        }
        friendshipMapper.delete(new LambdaQueryWrapper<Friendship>()
                .in(Friendship::getAccountId, accountIds)
                .or()
                .in(Friendship::getPeerAccountId, accountIds));
        friendshipReverseMapper.delete(new LambdaQueryWrapper<FriendshipReverse>()
                .in(FriendshipReverse::getAccountId, accountIds)
                .or()
                .in(FriendshipReverse::getPeerAccountId, accountIds));
        blocklistMapper.delete(new LambdaQueryWrapper<Blocklist>()
                .in(Blocklist::getOwnerAccountId, accountIds)
                .or()
                .in(Blocklist::getBlockedAccountId, accountIds));
        roomMemberMapper.delete(new LambdaQueryWrapper<RoomMember>().in(RoomMember::getAccountId, accountIds));
        accountRoomMapper.delete(new LambdaQueryWrapper<AccountRoom>().in(AccountRoom::getAccountId, accountIds));
        roomJoinRequestMapper.update(
                null,
                new LambdaUpdateWrapper<RoomJoinRequest>()
                        .eq(RoomJoinRequest::getStatus, "pending")
                        .and(w -> w.in(RoomJoinRequest::getAccountId, accountIds)
                                .or()
                                .in(RoomJoinRequest::getInviterAccountId, accountIds))
                        .set(RoomJoinRequest::getStatus, "rejected")
                        .set(RoomJoinRequest::getReviewedAt, OffsetDateTime.now()));
        conversationStateMapper.delete(new LambdaQueryWrapper<AccountConversationState>()
                .in(AccountConversationState::getAccountId, accountIds));
        List<String> uploadedAvatars = accountInfoMapper
                .selectList(new LambdaQueryWrapper<AccountInfo>()
                        .in(AccountInfo::getAccountId, accountIds)
                        .isNotNull(AccountInfo::getAvatar)
                        .select(AccountInfo::getAvatar))
                .stream()
                .filter(Objects::nonNull)
                .map(AccountInfo::getAvatar)
                .filter(ImageRules::isUploadedAvatar)
                .distinct()
                .toList();
        accountInfoMapper.delete(new LambdaQueryWrapper<AccountInfo>().in(AccountInfo::getAccountId, accountIds));
        accountMapper.delete(new LambdaQueryWrapper<Account>().in(Account::getId, accountIds));
        for (String avatarKey : uploadedAvatars) {
            deleteAvatarIfUnreferencedAfterCommit(avatarKey);
        }
    }

    /** 注册与建 agent 共用的一次建号：身份行 + 资料行，全部在调用方的事务里完成。 */
    private Account createAccount(
            String type, Long ownerAccountId, String email, String displayName, String credentialHash) {
        Account account =
                Account.builder().type(type).ownerAccountId(ownerAccountId).build();
        accountMapper.insert(account);

        accountInfoMapper.insert(AccountInfo.builder()
                .accountId(account.getId())
                .displayName(displayName)
                .email(email)
                .credentialHash(credentialHash)
                .build());
        return account;
    }

    /** `account_id` 形态只能换自己或自己名下 agent 的凭据：归属关系本身就是授权。 */
    private Account ownedAccount(CurrentAccount me, long accountId) {
        Account account = accountMapper.selectById(accountId);
        if (account == null) {
            throw ApiException.notFound("账号不存在");
        }
        if (account.getId() != me.accountId() && !Objects.equals(account.getOwnerAccountId(), me.accountId())) {
            throw ApiException.forbidden("这个账号不在你名下");
        }
        return account;
    }

    private AccountResponses.TokenResponse tokenResponse(
            long accountId, String type, String displayName, String avatar) {
        return tokenResponse(accountId, type, displayName, avatar, false);
    }

    private AccountResponses.TokenResponse tokenResponse(
            long accountId, String type, String displayName, String avatar, boolean agent) {
        LoginTokenService.Issued token = agent ? loginTokens.issueAgent(accountId) : loginTokens.issue(accountId);
        return new AccountResponses.TokenResponse(
                token.token(),
                token.expiresAt(),
                new AccountResponses.AccountSummary(accountId, type, displayName, avatar));
    }

    private static AccountResponses.AccountSummary summary(Account account, Map<Long, AccountInfo> infos) {
        AccountInfo info = infos.get(account.getId());
        return new AccountResponses.AccountSummary(
                account.getId(),
                account.getType(),
                info == null ? null : info.getDisplayName(),
                info == null ? null : info.getAvatar());
    }
}
