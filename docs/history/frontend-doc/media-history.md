# 头像与表情界面

## AI 用中文名收发自带表情

2026-12-27 13:57 CET   [2026-12-27 12:57 UTC]

**决策**：Jadekaninchen 给 16 个自带表情各起一个中文名，收到表情时换成 `[表情:名字]` 交给 AI，AI 在回复正文里写同样的标记即可主动发送。沿用 `mondchat_send`，不新增工具；名字对应表放在 Jadekaninchen，不改 Biz 接口。

**原因**：用户希望 AI 能认出并主动发送默认表情。所用模型不一定能看图，原始标记里只有一串 id，AI 无从理解。新增工具会被用户已有的 Agent 工具白名单拦下；自带表情的 id 不会变，因此不必为名字改接口和重新部署后端。

## 表情面板改为微信/QQ 式弹出面板

2026-12-26 23:30 CET   [2026-12-26 22:30 UTC]

**决策**：表情面板从居中弹窗改为贴着表情按钮向上弹出的无遮罩面板，去掉标题栏与「表情 / 表情包」两个 tab，底栏用包图标切换，搜索、最近使用与管理也收进底栏；格子去掉描边。主动刷新只留在管理弹窗，打开面板仍会按 `ETag` 静默确认版本。管理弹窗的包列表加封面图标，「添加表情」改成网格第一格的「+」，自带包不再显示置灰按钮。

**原因**：用户要求参考 QQ 与微信。原弹窗遮住会话、切包要先进第二个 tab，常用操作比主流聊天软件多一步。

## 自带表情包用第一个表情代替包名

2026-12-26 23:20 CET   [2026-12-26 22:20 UTC]

**决策**：表情面板与管理弹窗的包列表里，自带表情包显示第一个表情的小图，不显示「Jadekaninchen」；右侧标题行与格子 tooltip 同样不出现包名。个人包仍显示名字。

**原因**：用户要求直接用表情辨认自带包，不展示英文包名。

## 自带表情包只读展示

2026-12-26 23:12 CET   [2026-12-26 22:12 UTC]

**决策**：客户端按保留的 `pack_id = 0` 识别自带表情包：管理弹窗里禁用添加、重命名、删除，不计入 20 个包的额度；本地新建包插在它前面，与服务端顺序一致。图片仍走现有表情接口与磁盘缓存，不随客户端另打包一份。

**原因**：自带包服务端不可改，留着可点的按钮只会得到 404。用保留 id 而不是新增字段，旧版本留下的本地副本升级后也能正确识别，不会因 `304` 一直缺标记。

## 表情确认重试按首次 ticketId 收敛，选图并发前置忙（#157 二轮 review）

2026-12-12 01:30 CST   [2026-12-11 17:30 UTC]

**决策**：1）`uploadSticker` 增加 `reuseStickerId` / `onTicketIssued`：pending 记住首次签发的 `stickerId`，「重试上传」沿用它——服务端对同 id 的第二次确认回 `conflict`（409），客户端把它按「已落库」处理（`loadStickerPacks(force: true)` 对齐服务端后返回成功），确认「已提交但响应丢失」后重试不再插重复行、不占 100 额度；ticket 本身再签的新 id 只记不用。2）`_addSticker` 的「先压缩再落 pending」规则保留，头像与表情都在进选图器前就置 `_busy`，双击/回车不能并发两条流水线。3）`AppState.uploadRetryDelays` 暴露为测试可替换的静态字段（生产默认 0.5/1/2 秒不变），重试单测不再真等退避。4）测试加固：MockClient 回调内不再写 `expect`（`TestFailure` 会被包成 `network` 并被重试吞掉），断言回到测试主体；file_selector 通道 mock 加 `addTearDown` 复位；`api_error_test` 补 `room_full`、`invalid_reply`；新增「确认成功但响应丢失 → 自动重试/手动复用 id 都不插第二行」两个用例与「阶段置位后 `FileSystemException` → 文案清除、忙态复位」用例。

**原因**：独立 review 与二轮 OCR 指出：服务端 `uploadTicket` 每次 `UUID.randomUUID()`，UI 级「重试上传」重新申请凭证后带新 id 确认，先前已提交的那行不会被感知，同一对象出现两张表情并占用额度；测试断言写在 http 回调里失败即被吞；选图器在 `_busy` 置位前可被双击。

## 上传重试与待重试状态的验收复核修正

2026-12-12 00:45 CST   [2026-12-11 16:45 UTC]

**决策**：复核 PR #156（#150–#154）后修正客户端四处：1）表情「添加」改为先在 isolate 里压缩、成功才落 pending，`uploadSticker` 走 `alreadyPrepared`，手动「重试上传」复用同一份压缩字节，与头像侧对齐；本地压缩失败不再保留必然再次失败的 pending 占位。2）「重试上传」按钮只在 pending 目标包被选中时显示。3）头像与表情两侧对选图器、文件读取与 isolate 抛出的非 `ApiException` 增加通用兜底文案，阶段提示统一在 `finally` 清空，不再卡住。4）补重试分支测试：`upstream_unavailable`/5xx 自动重试、耗尽后共 4 次请求、非预压缩输入压缩一次且声明与 PUT 内容一致、isolate 错误保持 `ApiException.code`、`content_mismatch` 登记进错误码测试。后端 #150–#154 的实现复核结论为成立，未改动。

**原因**：#156 合并前没有独立 review。原实现表情侧把原始字节存入 pending，本地超限/坏图失败后「重试上传」永远同样失败，且重试会重新压缩；失败后切到别的包仍显示会传进上一个包的重试按钮；非 `ApiException` 异常不被捕获，阶段文案永久停在「正在压缩」。

## 压缩移入 isolate，上传加阶段提示与自动重试

2026-12-11 15:47 CET   [2026-12-11 14:47 UTC]

**决策**：`prepareAvatarAsync` / `prepareStickerAsync` 用 `Isolate.run` 在独立 isolate 执行解码、裁切与 WebP 编码；头像选图后先置 `_busy` 再压缩。`AppState.uploadAvatar` / `uploadSticker` 增加 `onStage` 四段提示（压缩 / 申请凭证 / 上传 / 保存），对 `network`、`upstream_unavailable` 与 5xx 按 0.5/1/2 秒退避重试 3 次，复用已压缩字节；4xx 不重试。表情上传失败保留原字节与目标包，管理弹窗给出「重试上传」。

**原因**：4–8MB 图片的同步压缩会冻住 Windows 客户端，用户先看到卡顿再看到转圈；上传失败后表情什么都不保留，只能重新选图。把压缩放进 isolate 让窗口保持响应，阶段提示与自动重试把「失败只能从头再来」收敛成一次可重试的操作。

## 图片缓存兜底到本机数据目录

2026-12-10 21:40 CET   [2026-12-10 20:40 UTC]

**决策**：`DiskImageCache` 增加 `fallbackRootDir`，在平台缓存目录与环境变量兜底都不可写时最后尝试该目录；桌面入口传入与设置、会话同一个本机数据目录下的 `image_cache`。

**原因**：有的环境里 MondChat 的 `settings.json`/`session.json` 全部落在 exe 同目录，说明用户 profile 下的缓存目录探测失败；`DiskImageCache` 因此根目录为 null 且没有任何报错，头像与表情每次启动都重新下载。登录页「记住我」卡片因此要等一次网络往返（约 1 秒）才出现头像。缓存目录不可写时至少应与设置共用同一个可写目录，而不是静默退化成无缓存。

## 图片缓存审查修正：构建依赖、清空竞态、解码重试与设置页反馈

2026-12-10 15:45 CST   [2026-12-10 07:45 UTC]

**决策**：
1. 桌面端不再直接依赖聚合包 `path_provider`，改为只依赖 `path_provider_windows` 并调用 `PathProviderWindows().getApplicationCachePath()`；重新生成 `windows/flutter/generated_plugins.cmake` 后 `FLUTTER_FFI_PLUGIN_LIST` 为空，Windows 原生构建不再要求 JDK。
2. `MediaImageStore` 增加缓存代与写清空串行队列：`bind` / `clearAll` 推进代，旧代下载完成后不再落盘、不写内存兜底；`clearAll` 等待清空队列完成；`whenComplete` 按任务身份移除在途记录。`DiskImageCache.getFile` 的校验/删除/索引更新进同一条写队列；`put` 的单次 `maxEntryBytes` 只能收紧缓存硬上限；启动对账的相同时间戳条目按 `storageId` 稳定淘汰。
3. 图片 URL 缓存键只剥离 OSS/S3/CloudFront 的明确签名参数，不再全局剥离 `token`、`policy`、`exp`、`sig`、`sign` 等可能有变体语义的通用参数。
4. `_CachedImageView` 解码失败重试时用 `_generation` 作为 `Image` 的 key 强制重建解析状态；`loader` 与 `evict + 重载` 都兜住异常并落到 `errorBuilder`；移除 `MoonAvatar.preferAsset` 死参数。
5. 设置页图片缓存大小在统计完成前显示「加载中」、失败显示「未知」，清理后继续显示实际字节数并标注「已清理」，清理失败提示并恢复按钮；表情面板测试替身的 `evict` / `clearAll` 同步删除磁盘文件。

**原因**：
1. `path_provider_android` 2.3.x 依赖 `jni` / `jni_flutter`，虽然桌面端从不使用 Android 实现，Flutter 仍会把 jni 当 Windows FFI 插件编译；只在生成文件里删一行会在下次构建被覆盖，必须从依赖树移除。
2. 注销账号后旧下载仍可能把头像/表情重新写回磁盘，破坏「注销即清空」的隐私承诺；读校验与写入/淘汰不在同一队列时还会把半写文件误判为损坏。解码重试只换 provider 实例不会触发 `FileImage` 重新 resolve，必须换 widget key。设置页原来把未知大小硬显示为 `0 B`，且清理失败只静默恢复按钮。

## 持久化本地图片缓存、内置头像直出资源与缓存清理策略

2026-12-10 02:18 CST   [2026-12-09 18:18 UTC]

**决策**：
1. 在 `desktop/lib/image_cache.dart` 引入统一持久化本地图片缓存（`DiskImageCache` + `MediaImageStore`），使用官方 `path_provider` 的 `getApplicationCacheDirectory()` 下建 `image_cache/{avatars,stickers,images}/` 与 `index.json`，替代原有无上限同步读盘的 `DesktopStickerImageCache` 与直连网络的头像加载；启动时异步扫描对账、清理临时/损坏文件与旧 `sticker_images` 目录。
2. 缓存 key 优先采用服务端稳定标识并做 SHA-256 哈希落盘（头像 `accountId + avatarKey`，表情 `stickerId` / `objectKey + sha256`，通用图优先内容 SHA-256 或剥离签名/token 查询参数后的归一化 URL），不把 token 写入文件名或索引；默认容量上限 200 MB + LRU 淘汰；动图 GIF/WebP 按原字节原子写盘不重编码；UI 统一以 `FileImage` 渲染以复用 Flutter L1 内存缓存并避免 UI 线程同步读盘；同 key 并发去重，上传头像/表情成功后写穿本地缓存；文件魔数校验与解码失败自动淘汰并重试降级。
3. 平台内置 9 张头像改为直接渲染随包 `assets/avatars/*.png` 资源，不走网络也不重复落磁盘缓存。
4. 退出登录（含 401）保留本地图片磁盘缓存（同时清空账号私有元数据 `stickers.json`），设置页新增「存储 -> 图片缓存」容量展示与一键「清理」入口；注销账号时连同本地图片缓存一并清空。
5. 后端 `AccountController`（带 `?v=` 版本号时）与 `StickerController` 图片读取接口补充内容 SHA-256 强 `ETag`、`If-None-Match` → `304` 与 `Cache-Control: private, max-age=31536000, immutable`。

**原因**：
1. 参考 Telegram/WeChat/QQ/Discord/Slack 桌面端普遍采用的「L1 内存解码缓存 + L2 平台缓存目录分用途落盘 + 容量上限 LRU」架构，解决每次重启或滚动重复走 Biz 代理回源 OSS 导致的带宽成本与闪烁体验问题，同时保持零重依赖（仅增官方 `path_provider`，无 SQLite/C 构建负担）。
2. 内置 9 张头像本就随安装包打包（共约 550 KB）且平台永不删除，直读随包资源可彻底消除每个使用默认头像账号的重复网络回源，并由 `AssetImage` 全局去重。
3. 头像与表情读取权限为「登录即可读」，磁盘仅存哈希文件名与图片字节、不含 token，跨退登/401 保留可避免会话过期重登引发集中回源风暴；设置页一键清理 + 注销清空兼顾空间管理与隐私控制。

## 客户端本地压缩、内置头像统一代理与表情包本地副本

2026-12-10 01:15 CST   [2026-12-09 17:15 UTC]

**决策**：
1. 引入纯 Dart `image` 与 `crypto` 依赖实现本地预处理（`image_processor.dart`）：头像居中裁成 512×512 的 WebP（质量 80），静态表情长边缩到 ≤512 的 WebP（质量 80），超限时降尺寸/降质（384 / 质量 55）重试一次；GIF 与 WebP 动图保留原文件不重编码；调试日志仅记录「原大小 → 压缩后大小」。
2. `MoonAvatar` 对内置与上传头像统一请求 `GET /api/accounts/{id}/avatar?v={key}`，保留随包本地图作为 404/离线兜底与资料选择器缩略图；首字头像继续本地生成。
3. 表情包元数据与 `ETag` 持久化到 `%APPDATA%\MondChat\stickers.json`，图片按不可变 `sticker_id` 磁盘缓存在 `%APPDATA%\MondChat\sticker_images\`（面板与消息气泡共用 `StickerImage` 组件）；打开面板先渲染本地副本再静默 `If-None-Match` 校验（`304` 不重绘），提供主动刷新按钮；增删包/表情成功后本地即时增量更新，退出登录全部清空。

**原因**：
1. 桌面端测试在无 MSVC 的开发机与 Linux CI 运行，纯 Dart `image` 4.13 支持有损 WebP 编码且无原生构建依赖，能把数 MB 原图压到几十 KB 显著降低上传流量与失败率，同时保留动图帧完整。
2. 跟随仓库现有 `%APPDATA%\MondChat\*.json` 存储风格（`settings.json`、`cache.json`、`session.json`），不引入原生 SQLite 插件；20 包×100 表情元数据上限可控，JSON 同步读写毫秒级完成且退出登录一键清空。

## 上传预览与可重试

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：资料编辑新增「上传图片」：本地先按扩展名与 2MB 上限校验，选图后立即显示本地预览，再走凭证 → 直传 → 落库；失败保留预览并显示「重试上传」。上传对象 key 与内置 key 一样进入本机 `avatars.json` 缓存。

**原因**：桌面端选文件与网络上传都可能失败，用户需要看到刚选的图才知道重试的是哪一张；服务端落库前不把本地预览当最终头像，成功后仍以服务端回显为准。缓存接受对象 key 是为了重登后头像仍能直接渲染，同时仍把本机文件当信任边界，形状不对就当没选过。

## 表情面板与文本标记

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：输入框左侧新增表情按钮，打开个人表情面板（包列表 + 表情网格）；点表情关闭面板并把 `[sticker:uuid]` 交给现有发送动作。气泡、引用块、会话预览与通知按同一规则解析：整条正文匹配才渲染图片，纯文字场景显示 `[表情]`。管理面板负责新建/删除包、加/删表情。

**原因**：不新增消息类型，客户端改动只在渲染与输入入口，历史消息与 WS 协议保持原样；接收人按 `sticker_id` 从 Biz 代理取图，图片请求带当前登录 token，私有桶不暴露公开地址。删除采用软删后，管理动作不会破坏聊天记录里的旧表情。
