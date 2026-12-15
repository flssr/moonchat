import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/api/models.dart';

void main() {
  test('本人资料按契约解析：gender 与生日可缺、可坏', () {
    final MyProfile full = MyProfile.fromJson(<String, dynamic>{
      'account_id': 1,
      'display_name': '阿月',
      'gender': 'female',
      'birthday': '1998-06-15',
    });
    expect(full.displayName, '阿月');
    expect(full.gender, 'female');
    expect(full.birthday, DateTime(1998, 6, 15));

    final MyProfile bare = MyProfile.fromJson(<String, dynamic>{
      'account_id': 1,
      'display_name': '阿月',
      'gender': null,
      'birthday': null,
    });
    expect(bare.gender, isNull);
    expect(bare.birthday, isNull);

    final MyProfile wrongType = MyProfile.fromJson(<String, dynamic>{
      'account_id': 1,
      'display_name': '阿月',
      'gender': 1,
    });
    expect(wrongType.gender, isNull);
    expect(wrongType.displayName, '阿月');
  });

  test('生日只取日历日，坏值不抛', () {
    final Account offset = Account.fromJson(<String, dynamic>{
      'account_id': 1,
      'type': 'human',
      'display_name': '阿月',
      'birthday': '2000-01-20T00:00:00+08:00',
    });
    expect(offset.birthday, DateTime(2000, 1, 20));

    final Account malformed = Account.fromJson(<String, dynamic>{
      'account_id': 1,
      'type': 'human',
      'display_name': '阿月',
      'birthday': 'not-a-date',
    });
    expect(malformed.birthday, isNull);
  });

  test('消息的 reply_to 可选：带摘要时解析，普通消息为 null', () {
    final MessageRecord reply = MessageRecord.fromJson(<String, dynamic>{
      'message_id': '91',
      'conversation_id': '42',
      'conv_seq': '2',
      'sender_id': '1',
      'text': '回复正文',
      'sent_at': '2026-12-03T10:01:00Z',
      'conversation_type': 'dm',
      'conversation_ref': '2',
      'reply_to': <String, dynamic>{
        'message_id': '90',
        'sender_id': '2',
        'text': '被引用的原文',
      },
    });
    expect(reply.replyTo?.messageId, '90');
    expect(reply.replyTo?.senderId, 2);
    expect(reply.replyTo?.text, '被引用的原文');

    final MessageRecord plain = MessageRecord.fromJson(<String, dynamic>{
      'message_id': '92',
      'conversation_id': '42',
      'conv_seq': '3',
      'sender_id': '2',
      'text': '普通消息',
      'sent_at': '2026-12-03T10:02:00Z',
      'conversation_type': 'dm',
      'conversation_ref': '2',
      'reply_to': null,
    });
    expect(plain.replyTo, isNull);
  });

  test('群详情带回简介与成员上限，旧群没有简介就是 null（issue #38）', () {
    final RoomDetail withIntro = RoomDetail.fromJson(<String, dynamic>{
      'name': '月球基地',
      'description': '值班群，夜里两点也有人在线。',
      'owner_account_id': 1,
      'member_count': 2,
      'member_limit': 200,
      'created_at': '2026-11-09T10:00:00Z',
    });
    expect(withIntro.description, '值班群，夜里两点也有人在线。');
    expect(withIntro.memberLimit, 200);

    final RoomDetail oldRoom = RoomDetail.fromJson(<String, dynamic>{
      'name': '补给站',
      'description': null,
      'owner_account_id': 3,
      'member_count': 1,
      'created_at': '2026-11-09T11:00:00Z',
    });
    expect(oldRoom.description, isNull);
    // 旧响应没有 member_limit：按 0 处理，界面退回只显示人数、不写死上限。
    expect(oldRoom.memberLimit, 0);
  });
}
