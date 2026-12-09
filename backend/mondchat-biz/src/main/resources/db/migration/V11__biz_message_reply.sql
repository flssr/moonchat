-- 消息引用只存被引用消息 id；摘要按接收人可见范围现算，不复制正文扩大可见范围。
alter table message add column reply_to_message_id bigint;

create index message_reply_to_idx on message (reply_to_message_id)
    where reply_to_message_id is not null;
