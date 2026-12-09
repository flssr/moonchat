package im.mondchat.biz.mapper.message.row;

import lombok.Data;

/** 群会话授权单条 SQL 投影：发送者状态、群存在性与有效成员关系。 */
@Data
public class RoomSendAuthzRow {

    private String senderStatus;
    private Boolean roomExists;
    private Boolean roomMember;
}
