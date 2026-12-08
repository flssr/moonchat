package im.mondchat.biz.service.account;

/** agent 账号密钥的认证：明文 → 确定性哈希 → 按 `credential_hash` 反查账号。 */
public interface AccountKeyService {

    /** 查不到账号回 `unauthenticated`（不区分密钥错与账号不存在）；账号冻结回 `account_frozen`。 */
    long authenticate(String plainKey);
}
