import type { TransportPort } from "../types.js";

const DISPLAY_NAME_REFRESH_COOLDOWN_MS = 60_000;

export class DisplayNameCache {
  private readonly names = new Map<string, string>();
  private refreshedAt = 0;
  private refreshing = false;

  constructor(private readonly transport: TransportPort) {}

  async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const [friendsRes, roomsRes] = await Promise.allSettled([
        this.transport.listFriends(),
        this.transport.listRooms(),
      ]);
      if (friendsRes.status === "fulfilled") {
        for (const friend of friendsRes.value) {
          const name = friend.displayName?.trim();
          if (friend.peerAccountId && name) {
            this.names.set(`dm:${friend.peerAccountId}`, name);
          }
        }
      }
      if (roomsRes.status === "fulfilled") {
        for (const room of roomsRes.value) {
          const name = room.name?.trim();
          if (room.roomId && name) {
            this.names.set(`room:${room.roomId}`, name);
          }
        }
      }
      this.refreshedAt = Date.now();
    } finally {
      this.refreshing = false;
    }
  }

  lookup(convKey: string, shouldRefresh: boolean): string | null {
    const cached = this.names.get(convKey) ?? null;
    if (
      !cached &&
      shouldRefresh &&
      Date.now() - this.refreshedAt > DISPLAY_NAME_REFRESH_COOLDOWN_MS
    ) {
      void this.refresh();
    }
    return cached;
  }
}
