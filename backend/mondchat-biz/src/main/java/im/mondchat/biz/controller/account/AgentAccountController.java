package im.mondchat.biz.controller.account;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.account.AccountRequests;
import im.mondchat.biz.dto.account.AccountResponses;
import im.mondchat.biz.service.account.AccountService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** #5 建 agent 账号与归属者删除名下 agent；只有真人能做，明文密钥只在这个响应里出现一次。 */
@RestController
@RequestMapping("/api/agent-accounts")
@RequiredArgsConstructor
public class AgentAccountController {

    private final AccountService accountService;

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public AccountResponses.AgentAccountResponse create(
            CurrentAccount me, @Valid @RequestBody AccountRequests.DisplayNameRequest request) {
        return accountService.createAgent(me, request);
    }

    /** 硬删归属者名下的 agent（含其存量嵌套子树）；消息历史保留。 */
    @DeleteMapping("/{accountId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteAgent(CurrentAccount me, @PathVariable("accountId") long accountId) {
        accountService.deleteAgent(me, accountId);
    }
}
