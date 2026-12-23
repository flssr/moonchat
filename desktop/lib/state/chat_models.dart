import '../api/models.dart';

/// Lifecycle of an outgoing chat bubble.
enum MessageState { sending, sent, failed }

/// Conversation coordinate: peer account id for DMs, `room_id` for rooms
/// (`docs/truth/frontend/README.md`).
class Conversation {
  Conversation({
    required this.type,
    required this.targetId,
    required this.title,
    this.ownerAccountId,
    this.memberCount,
  });

  final String type; // 'dm' | 'room'
  final int targetId;
  final String title;
  final int? ownerAccountId;
  final int? memberCount;

  String get key => '$type:$targetId';
  bool get isRoom => type == 'room';
}

class ChatMessage {
  ChatMessage({
    required this.localId,
    required this.conversationKey,
    required this.text,
    required this.sentAt,
    required this.state,
    required this.mine,
    required this.senderAccountId,
    this.serverIdText,
    this.convSeq,
    this.clientMessageId,
    this.senderName,
    this.replyTo,
  });

  final String localId;
  final String conversationKey;
  String text;
  DateTime sentAt;
  MessageState state;
  final bool mine;

  /// `message_id` is the message identity and may exceed JS's 2^53;
  /// always compare it as a string.
  String? serverIdText;

  /// Strict in-conversation order; a local "sending" message has no seq yet.
  int? convSeq;

  /// Reused across network retries; the server deduplicates by it.
  String? clientMessageId;
  String? senderName;

  /// Snapshot of the quoted message; a sending local bubble shows it right
  /// away, and the server echo wins once it arrives.
  MessageReply? replyTo;

  /// Used to resolve sender name and avatar in rooms; in a DM the peer of the
  /// conversation is the target account.
  int senderAccountId;
}
