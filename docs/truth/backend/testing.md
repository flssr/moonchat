# 测试与验证

后端测试使用 Testcontainers 启动真 PostgreSQL 与 Redis；不依赖 Docker 的单元测试覆盖纯状态、协议和拒绝策略。Turms Admin 的历史测试由 JDK `HttpServer` 假服务替代，真实 Turms smoke 只服务 legacy 兼容模式。

## Dispatch 验收底线

- READY 顺序：REGISTERING 返回 `MISSING`，READY 是第一条业务帧。
- 注册/关闭竞态：认证、注册、READY 各时点关闭或 draining，不出现关闭后 READY，也不让旧清理影响新连接。
- 租约：续期返回 0、Redis 故障、offload 拒绝均在 `lease_deadline` 前关闭；续期不重建路由。
- 跨账号隔离：篡改 route/account/target 时 Biz 与 Dispatch 两层都阻断。
- 账号级 payload：发送者 delta=0，其他接收人 delta=1；已读事件不跨账号。
- 提交边界：队列满、执行器关闭、Redis/gRPC 超时时已提交 REST 仍成功，PG 数据正确。
- 慢连接：无无界出站增长、无 `.sync()`，超限关闭。
- 安全与关闭：非法 JWT、超大帧、重复认证按协议关闭；draining 全过程有超时界。

## Biz 数据与一致性

接口与持久层测试覆盖：

- `conv_seq` 同会话唯一、分配与插入同事务、回滚无可见空洞。
- 完整 `ConversationState` 来自同一 SQL/快照，`read_seq <= latest_seq`。
- `visibility_start_seq > 1`、无可见历史、`latest_message` 为空时不产生虚假缺口。
- 批量未读快照、`before_seq`/`after_seq` 历史、已读校验与只前进。
- 路由 hash 缺失的精确索引清理、账号/target 篡改阻断、按账号构造事件 payload。

客户端 SYNC 的参考规则见[同步契约](../frontend/dispatch-sync.md)。随机乱序、重复、缺口、READY/快照/HTTP 边界注入与最后事件丢失属于参考客户端验收项；本轮不修改 Flutter/Windows 客户端。

## OpenAPI 与前端

`/v3/api-docs` 由 controller 与 DTO 生成；`docs/openapi.json` 由 `OpenApiDocTest` 生成并逐字节校验，不手改。

现有 Flutter 仍走历史 Turms 通道，其 `flutter analyze`、`flutter test`、Web/Windows build 只验证旧客户端，不代表 Dispatch 客户端已适配。
