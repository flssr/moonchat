import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/dispatch/client.dart';

/// 真实后端联调：不 mock HTTP，也不 mock WebSocket。
/// 运行前启动 Biz + Dispatch + PG + Redis，并设置：
/// `MONDCHAT_E2E_API_BASE=http://127.0.0.1:28080`
void main() {
  final String base = (Platform.environment['MONDCHAT_E2E_API_BASE'] ?? '')
      .trim();
  final Object skip = base.isEmpty
      ? '设置 MONDCHAT_E2E_API_BASE 后运行真实后端联调'
      : false;

  test(
    '客户端 REST 发送、Dispatch 输入状态与 WS 接收、快照和历史一致',
    () async {
      final ApiClient api = ApiClient(baseUrl: base);
      addTearDown(api.close);

      final String suffix = DateTime.now().microsecondsSinceEpoch.toString();
      final String e2eCode =
          (Platform.environment['MONDCHAT_E2E_EMAIL_CODE'] ?? '000000').trim();
      final RegisteredAccount first = await api.register(
        email: 'client-e2e-$suffix-a@example.com',
        password: 'password1',
        displayName: 'client-a',
        emailCode: e2eCode,
      );
      final RegisteredAccount second = await api.register(
        email: 'client-e2e-$suffix-b@example.com',
        password: 'password1',
        displayName: 'client-b',
        emailCode: e2eCode,
      );
      final LoginResult firstLogin = await api.login(
        email: 'client-e2e-$suffix-a@example.com',
        password: 'password1',
      );
      final LoginResult secondLogin = await api.login(
        email: 'client-e2e-$suffix-b@example.com',
        password: 'password1',
      );

      await api.requestFriend(
        token: firstLogin.token,
        peerAccountId: second.accountId,
      );
      await api.respondFriend(
        token: secondLogin.token,
        peerAccountId: first.accountId,
        action: 'accept',
      );

      final AccountSession session = await api.sessionForOwner(
        token: secondLogin.token,
        accountId: second.accountId,
      );
      final DispatchCredential credential = session.dispatch!;
      expect(credential.gatewayUrl, endsWith('/im'));

      final AccountSession firstSession = await api.sessionForOwner(
        token: firstLogin.token,
        accountId: first.accountId,
      );

      final Completer<int> ready = Completer<int>();
      final Completer<int> firstReady = Completer<int>();
      final Completer<MessageRecord> received = Completer<MessageRecord>();
      final Completer<MessageRecord> replyReceived = Completer<MessageRecord>();
      final Completer<TypingEvent> receivedTyping = Completer<TypingEvent>();
      final DispatchClient dispatch = DispatchClient();
      final DispatchClient firstDispatch = DispatchClient();
      addTearDown(dispatch.disconnect);
      addTearDown(firstDispatch.disconnect);

      await dispatch.connect(
        credential: credential,
        handlers: DispatchHandlers(
          onReady: (int intervalMs) {
            if (!ready.isCompleted) {
              ready.complete(intervalMs);
            }
          },
          onMessage: (MessageRecord message) {
            if (!received.isCompleted) {
              received.complete(message);
            } else if (!replyReceived.isCompleted) {
              replyReceived.complete(message);
            }
          },
          onRead: (ConversationState state) {},
          onTyping: (TypingEvent event) {
            if (!receivedTyping.isCompleted) {
              receivedTyping.complete(event);
            }
          },
          onClosed: (Object? error) {
            if (!received.isCompleted) {
              received.completeError(error ?? StateError('Dispatch 提前关闭'));
            }
          },
        ),
      );
      await firstDispatch.connect(
        credential: firstSession.dispatch!,
        handlers: DispatchHandlers(
          onReady: (int intervalMs) {
            if (!firstReady.isCompleted) {
              firstReady.complete(intervalMs);
            }
          },
          onMessage: (MessageRecord message) {},
          onRead: (ConversationState state) {},
          onTyping: (TypingEvent event) {},
          onClosed: (Object? error) {
            if (!firstReady.isCompleted) {
              firstReady.completeError(error ?? StateError('Dispatch 提前关闭'));
            }
          },
        ),
      );

      expect(
        await ready.future.timeout(const Duration(seconds: 10)),
        greaterThan(0),
      );
      expect(
        await firstReady.future.timeout(const Duration(seconds: 10)),
        greaterThan(0),
      );

      firstDispatch.sendTyping('${second.accountId}');
      final TypingEvent typing = await receivedTyping.future.timeout(
        const Duration(seconds: 10),
      );
      expect(typing.senderId, first.accountId);
      expect(typing.conversationKey, 'dm:${first.accountId}');
      expect(typing.expiresInMs, greaterThan(0));

      final String text = '真实客户端消息 $suffix';
      await api.sendMessage(
        token: firstLogin.token,
        conversationType: 'dm',
        conversationRef: '${second.accountId}',
        text: text,
        clientMessageId: 'client-e2e-$suffix',
      );

      final MessageRecord message = await received.future.timeout(
        const Duration(seconds: 10),
      );
      expect(message.text, text);
      expect(message.senderId, first.accountId);
      expect(message.conversationType, 'dm');
      expect(message.conversationRef, '${first.accountId}');

      final List<ConversationState> snapshot = await api.unreadSnapshot(
        secondLogin.token,
      );
      expect(
        snapshot.any(
          (ConversationState state) =>
              state.conversationType == 'dm' &&
              state.conversationRef == '${first.accountId}',
        ),
        isTrue,
      );

      final List<MessageRecord> history = await api.history(
        token: secondLogin.token,
        conversationType: 'dm',
        conversationRef: '${first.accountId}',
      );
      expect(history.any((MessageRecord item) => item.text == text), isTrue);

      final ConversationState read = await api.markRead(
        token: secondLogin.token,
        conversationType: 'dm',
        conversationRef: '${first.accountId}',
        readSeq: message.convSeq,
        readMessageId: message.messageId,
      );
      expect(read.readSeq, greaterThanOrEqualTo(message.convSeq));

      final String replyText = '真实客户端引用回复 $suffix';
      final MessageRecord reply = await api.sendMessage(
        token: firstLogin.token,
        conversationType: 'dm',
        conversationRef: '${second.accountId}',
        text: replyText,
        clientMessageId: 'client-e2e-reply-$suffix',
        replyToMessageId: message.messageId,
      );
      expect(reply.replyTo?.messageId, message.messageId);
      expect(reply.replyTo?.senderId, first.accountId);
      expect(reply.replyTo?.text, text);

      final MessageRecord pushedReply = await replyReceived.future.timeout(
        const Duration(seconds: 10),
      );
      expect(pushedReply.messageId, reply.messageId);
      expect(pushedReply.replyTo?.messageId, message.messageId);
      expect(pushedReply.replyTo?.senderId, first.accountId);
      expect(pushedReply.replyTo?.text, text);

      final List<MessageRecord> historyWithReply = await api.history(
        token: secondLogin.token,
        conversationType: 'dm',
        conversationRef: '${first.accountId}',
      );
      final MessageRecord storedReply = historyWithReply.firstWhere(
        (MessageRecord item) => item.messageId == reply.messageId,
      );
      expect(storedReply.replyTo?.messageId, message.messageId);
      expect(storedReply.replyTo?.senderId, first.accountId);
      expect(storedReply.replyTo?.text, text);

      await expectLater(
        api.sendMessage(
          token: firstLogin.token,
          conversationType: 'dm',
          conversationRef: '${second.accountId}',
          text: '引用不存在的消息',
          clientMessageId: 'client-e2e-invalid-reply-$suffix',
          replyToMessageId: '999999999999999',
        ),
        throwsA(
          isA<ApiException>().having(
            (ApiException e) => e.code,
            'code',
            'invalid_reply',
          ),
        ),
      );

      final Room room = await api.createRoom(
        token: firstLogin.token,
        name: 'e2e-${suffix.substring(suffix.length - 8)}',
      );
      await api.addMember(
        token: firstLogin.token,
        roomId: room.roomId,
        accountId: second.accountId,
      );
      expect(
        await api.roomMemberCount(
          token: secondLogin.token,
          roomId: room.roomId,
        ),
        2,
      );
    },
    skip: skip,
    timeout: const Timeout(Duration(seconds: 60)),
  );

  test(
    '客户端创建并删除 agent：真实 Biz 硬删账号与密钥、保留消息历史',
    () async {
      final ApiClient api = ApiClient(baseUrl: base);
      addTearDown(api.close);

      final String suffix = DateTime.now().microsecondsSinceEpoch.toString();
      final String e2eCode =
          (Platform.environment['MONDCHAT_E2E_EMAIL_CODE'] ?? '000000').trim();
      await api.register(
        email: 'client-agent-e2e-$suffix@example.com',
        password: 'password1',
        displayName: 'agent-owner',
        emailCode: e2eCode,
      );
      final LoginResult login = await api.login(
        email: 'client-agent-e2e-$suffix@example.com',
        password: 'password1',
      );
      final CreatedAgent created = await api.createAgent(
        token: login.token,
        displayName: 'client-agent',
      );

      List<Account> accounts = await api.mine(login.token);
      expect(
        accounts.any((Account a) => a.accountId == created.accountId),
        isTrue,
      );

      final String text = '删除 agent 前的消息 $suffix';
      await api.sendMessage(
        token: login.token,
        conversationType: 'dm',
        conversationRef: '${created.accountId}',
        text: text,
        clientMessageId: 'client-agent-e2e-$suffix',
      );

      await api.deleteAgent(token: login.token, accountId: created.accountId);

      accounts = await api.mine(login.token);
      expect(
        accounts.any((Account a) => a.accountId == created.accountId),
        isFalse,
      );
      await expectLater(
        api.sessionForAgentKey(created.accountKey),
        throwsA(
          isA<ApiException>().having(
            (ApiException e) => e.code,
            'code',
            'unauthenticated',
          ),
        ),
      );

      final List<MessageRecord> history = await api.history(
        token: login.token,
        conversationType: 'dm',
        conversationRef: '${created.accountId}',
      );
      expect(history.any((MessageRecord item) => item.text == text), isTrue);
    },
    skip: skip,
    timeout: const Timeout(Duration(seconds: 60)),
  );
}
