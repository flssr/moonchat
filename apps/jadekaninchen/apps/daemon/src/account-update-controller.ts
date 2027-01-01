import type {
  AccountManager,
  AccountPublicView,
  ConfigStore,
} from "@jadekaninchen/core";

export function effectivePersonaId(raw: unknown): string {
  if (typeof raw !== "string") return "default";
  const trimmed = raw.trim();
  return trimmed || "default";
}

export interface AccountUpdateOutcome {
  account: AccountPublicView;
  runtimeReloaded: boolean;
  resetSessions: number;
  personaSwitched: boolean;
  previousActiveId: string;
  nextActiveId: string;
}

/**
 * Serializes per-account `PUT /api/accounts/:id` updates so concurrent writes
 * cannot interleave persisted config and runtime reloads, and atomically rolls
 * back the entire prior account snapshot when hot runtime reload fails.
 */
export class AccountUpdateController {
  private readonly store: ConfigStore;
  private readonly accountManager: AccountManager;
  private readonly resetSessionsAfterPersonaChange: (
    accountId: string,
  ) => Promise<void>;
  private readonly chains = new Map<string, Promise<void>>();

  constructor(options: {
    store: ConfigStore;
    accountManager: AccountManager;
    resetSessionsAfterPersonaChange: (accountId: string) => Promise<void>;
  }) {
    this.store = options.store;
    this.accountManager = options.accountManager;
    this.resetSessionsAfterPersonaChange =
      options.resetSessionsAfterPersonaChange;
  }

  async updateAccount(
    id: string,
    body: Record<string, unknown>,
  ): Promise<AccountUpdateOutcome> {
    const prev = this.chains.get(id) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.catch(() => {}).then(() => gate);
    this.chains.set(id, tail);

    await prev.catch(() => {});
    try {
      return await this.performUpdate(id, body);
    } finally {
      release();
      if (this.chains.get(id) === tail) {
        this.chains.delete(id);
      }
    }
  }

  private async performUpdate(
    id: string,
    body: Record<string, unknown>,
  ): Promise<AccountUpdateOutcome> {
    const previousAccount = this.store.getAccount(id);
    const previousSecrets =
      body.accountKey !== undefined ? this.store.readSecrets(id) : null;
    const previousActiveId = effectivePersonaId(previousAccount?.persona);
    const previousPresetId = previousAccount?.presetId;

    const updated = this.store.updateAccount(id, body);
    const nextActiveId = effectivePersonaId(updated.persona);
    const personaSwitched = nextActiveId !== previousActiveId;
    const presetChanged =
      previousPresetId !== undefined && updated.presetId !== previousPresetId;
    const groupPolicyChanged =
      previousAccount !== undefined &&
      JSON.stringify(previousAccount.groupPolicy) !==
        JSON.stringify(updated.groupPolicy);
    const running = this.accountManager.getAccountStatus(id)?.running;

    let runtimeReloaded = false;
    let resetSessions = 0;

    if (presetChanged && running) {
      try {
        const reloadRes = await this.accountManager.reloadAccountRuntime(id);
        runtimeReloaded = reloadRes.runtimeReloaded;
        resetSessions = reloadRes.resetSessions;
      } catch (err) {
        if (previousAccount) {
          this.store.restoreAccount(previousAccount, previousSecrets);
        }
        throw err;
      }
    }

    if (groupPolicyChanged && running) {
      this.accountManager.updateAccountGroupPolicy(id, updated.groupPolicy);
    }

    if (personaSwitched && !runtimeReloaded) {
      await this.resetSessionsAfterPersonaChange(id);
    }

    return {
      account: updated,
      runtimeReloaded,
      resetSessions,
      personaSwitched,
      previousActiveId,
      nextActiveId,
    };
  }
}
