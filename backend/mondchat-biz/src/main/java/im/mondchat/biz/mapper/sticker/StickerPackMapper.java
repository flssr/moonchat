package im.mondchat.biz.mapper.sticker;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.StickerPack;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface StickerPackMapper extends BaseMapper<StickerPack> {

    /**
     * 低成本计算当前账号表情包与表情的版本指纹：覆盖建包、删包、重命名、加表情、删表情五类变更，
     * 即使同一微秒发生多次变更也能被总行数、最大 id 与名字哈希区分。
     */
    @Select("""
            select concat_ws(':',
                coalesce(p.pack_total, 0),
                coalesce(p.pack_active, 0),
                coalesce(p.max_pack_id, 0),
                coalesce(p.max_pack_ts, 0),
                coalesce(p.name_hash, 0),
                coalesce(s.sticker_total, 0),
                coalesce(s.sticker_active, 0),
                coalesce(s.max_sticker_ts, 0)
            )
            from (
                select
                    count(*) as pack_total,
                    count(*) filter (where deleted_at is null) as pack_active,
                    max(id) as max_pack_id,
                    max((extract(epoch from greatest(created_at, coalesce(deleted_at, created_at))) * 1000000)::bigint) as max_pack_ts,
                    sum(hashtext(id::text || ':' || name)) as name_hash
                from sticker_pack
                where owner_account_id = #{ownerAccountId}
            ) p
            cross join (
                select
                    count(*) as sticker_total,
                    count(*) filter (where st.deleted_at is null) as sticker_active,
                    max((extract(epoch from greatest(st.created_at, coalesce(st.deleted_at, st.created_at))) * 1000000)::bigint) as max_sticker_ts
                from sticker st
                join sticker_pack sp on sp.id = st.pack_id
                where sp.owner_account_id = #{ownerAccountId}
            ) s
            """)
    String versionFingerprint(@Param("ownerAccountId") long ownerAccountId);
}
