part of 'api_client.dart';

/// Room admin and join approval endpoints, only called once the server reports `my_role`.
extension RoomAdminApi on ApiClient {
  Future<void> setRoomAdmin({
    required String token,
    required int roomId,
    required int accountId,
    required bool admin,
  }) async {
    await _send(
      admin ? 'PUT' : 'DELETE',
      '/api/rooms/$roomId/admins/$accountId',
      token: token,
    );
  }

  Future<List<RoomJoinRequest>> joinRequests({
    required String token,
    required int roomId,
  }) async {
    final JsonMap json = await _send(
      'GET',
      '/api/rooms/$roomId/join-requests',
      token: token,
    );
    return _items(json).map(RoomJoinRequest.fromJson).toList();
  }

  Future<void> reviewJoinRequest({
    required String token,
    required int roomId,
    required int requestId,
    required bool approve,
  }) async {
    final String action = approve ? 'approve' : 'reject';
    await _send(
      'POST',
      '/api/rooms/$roomId/join-requests/$requestId/$action',
      token: token,
    );
  }
}
