export interface OwnSentRecord {
  messageId: string;
  clientMessageId: string | null;
}

/**
 * Ring of recently sent message identifiers used to distinguish our own echoes
 * from manual human takeovers on the same account.
 */
export class OwnSentRing {
  private readonly recent: OwnSentRecord[] = [];

  remember(
    messageId: string | null | undefined,
    clientMessageId: string | null | undefined,
  ): void {
    if (!messageId && !clientMessageId) return;
    if (clientMessageId) {
      const existing = this.recent.find(
        (entry) => entry.clientMessageId === clientMessageId,
      );
      if (existing) {
        if (messageId) existing.messageId = messageId;
        return;
      }
    }
    this.recent.push({
      messageId: messageId ?? "",
      clientMessageId: clientMessageId ?? null,
    });
    if (this.recent.length > 64) {
      this.recent.splice(0, this.recent.length - 64);
    }
  }

  wasSentByUs(messageId: string, clientMessageId: string | null): boolean {
    return this.recent.some(
      (entry) =>
        (Boolean(messageId) && entry.messageId === messageId) ||
        (Boolean(clientMessageId) && entry.clientMessageId === clientMessageId),
    );
  }

  forgetClientId(clientMessageId: string | null | undefined): void {
    if (!clientMessageId) return;
    const index = this.recent.findIndex(
      (entry) => entry.clientMessageId === clientMessageId,
    );
    if (index >= 0) {
      this.recent.splice(index, 1);
    }
  }
}
