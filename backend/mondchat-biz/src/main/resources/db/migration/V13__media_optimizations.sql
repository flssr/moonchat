-- 1) 平台内置头像统一为私有 OSS 对象 key（avatars/builtin/{type}-{n}.webp），与上传头像共用读取代理。
-- 2) 为 sticker.object_key 建索引，支撑 SHA-256 内容去重后的按引用计数清理。
-- 回滚：
--   drop index if exists sticker_object_key_idx;
--   update account_info set avatar = case avatar
--       when 'avatars/builtin/human-1.webp' then 'female_01'
--       when 'avatars/builtin/human-2.webp' then 'female_02'
--       when 'avatars/builtin/human-3.webp' then 'female_03'
--       when 'avatars/builtin/human-4.webp' then 'male_01'
--       when 'avatars/builtin/human-5.webp' then 'male_02'
--       when 'avatars/builtin/human-6.webp' then 'male_03'
--       when 'avatars/builtin/agent-1.webp' then 'agent_blue'
--       when 'avatars/builtin/agent-2.webp' then 'agent_pink'
--       when 'avatars/builtin/agent-3.webp' then 'agent_gold'
--       else avatar end
--   where avatar like 'avatars/builtin/%';
update account_info
set avatar = case avatar
    when 'female_01' then 'avatars/builtin/human-1.webp'
    when 'female_02' then 'avatars/builtin/human-2.webp'
    when 'female_03' then 'avatars/builtin/human-3.webp'
    when 'male_01' then 'avatars/builtin/human-4.webp'
    when 'male_02' then 'avatars/builtin/human-5.webp'
    when 'male_03' then 'avatars/builtin/human-6.webp'
    when 'agent_blue' then 'avatars/builtin/agent-1.webp'
    when 'agent_pink' then 'avatars/builtin/agent-2.webp'
    when 'agent_gold' then 'avatars/builtin/agent-3.webp'
    else avatar
end
where avatar in (
    'female_01', 'female_02', 'female_03',
    'male_01', 'male_02', 'male_03',
    'agent_blue', 'agent_pink', 'agent_gold'
);

create index sticker_object_key_idx on sticker (object_key);
