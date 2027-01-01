export interface PersonaSwitchAnnouncementParams {
  previousPersonaId: string;
  previousPersonaName: string;
  newPersonaId: string;
  newPersonaName: string;
  /** Include room conversations; default false to avoid spamming groups. */
  includeRooms?: boolean;
}

export interface PersonaSwitchAnnouncementResult {
  attempted: number;
  sent: number;
  skippedBusy: number;
  skippedSuppressed: number;
  failed: number;
}
