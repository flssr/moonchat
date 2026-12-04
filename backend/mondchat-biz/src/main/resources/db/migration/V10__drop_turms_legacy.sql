-- Turms 已退出运行链路：只删除 Turms 专用字段与投影 outbox，账号、群、消息等业务数据保持不动。
drop table if exists domain_event;

alter table account drop constraint if exists account_sync_chk;
alter table account drop column if exists turms_sync_state;

alter table room_info drop constraint if exists room_info_sync_chk;
alter table room_info drop constraint if exists room_info_turms_group_uq;
alter table room_info drop column if exists turms_group_id;
alter table room_info drop column if exists turms_sync_state;
