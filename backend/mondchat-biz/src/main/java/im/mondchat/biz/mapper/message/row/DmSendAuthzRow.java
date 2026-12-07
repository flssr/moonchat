package im.mondchat.biz.mapper.message.row;

import lombok.Data;

/** 私聊发送授权单条 SQL 投影：发送者状态、对端存在性、双向拉黑与好友关系。 */
@Data
public class DmSendAuthzRow {

    private String senderStatus;
    private Boolean peerExists;
    private Boolean blocked;
    private Boolean friends;
}
