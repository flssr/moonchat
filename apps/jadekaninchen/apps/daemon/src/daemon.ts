import fs from 'node:fs';
import {
  AccountManager,
  ConfigStore,
  getGlobalPaths,
  type AgentPresetConfig,
  type ConversationRuntime,
  type LogEntry,
  type TransportFactory,
} from '@jadekaninchen/core';
import { AcpAgentAdapter } from '@jadekaninchen/runtime-acp';
import { DirectLlmAdapter } from '@jadekaninchen/runtime-direct-llm';
import { ControlHttpServer } from './control-server.js';

export interface DaemonOptions {
  homeDir?: string;
  host?: string;
  port?: number;
  autoStartAccounts?: boolean;
  writePidFile?: boolean;
  transportFactory?: TransportFactory;
  onLog?: (entry: LogEntry) => void;
}

export function createRuntimeFromPreset(params: {
  preset: AgentPresetConfig;
  llmApiKey?: string;
  onLog: (entry: Omit<LogEntry, 'ts'>) => void;
}): ConversationRuntime {
  if (params.preset.type === 'acp') {
    return new AcpAgentAdapter({
      preset: params.preset,
      onLog: params.onLog,
    });
  }
  return new DirectLlmAdapter({
    preset: params.preset,
    apiKey: params.llmApiKey,
  });
}

export class JadekaninchenDaemon {
  readonly store: ConfigStore;
  readonly accountManager: AccountManager;
  readonly controlServer: ControlHttpServer;
  private readonly writePidFile: boolean;
  private readonly autoStartAccounts: boolean;
  private stopped = false;

  constructor(options: DaemonOptions = {}) {
    this.store = new ConfigStore(options.homeDir);
    const cfg = this.store.getGlobalConfig();
    const globalPaths = getGlobalPaths(this.store.homeDir);
    this.writePidFile = options.writePidFile ?? true;
    this.autoStartAccounts = options.autoStartAccounts ?? true;

    this.accountManager = new AccountManager({
      store: this.store,
      transportFactory: options.transportFactory,
      runtimeFactory: ({ preset, llmApiKey, onLog }) =>
        createRuntimeFromPreset({ preset, llmApiKey, onLog }),
      onLogSink: (entry) => {
        try {
          fs.appendFileSync(
            globalPaths.logFile,
            `[${entry.ts}] [${entry.level.toUpperCase()}] [${entry.scope}${entry.accountId ? `:${entry.accountId}` : ''}] ${entry.message}\n`,
            'utf8',
          );
        } catch {
          // ignore disk log errors
        }
        options.onLog?.(entry);
      },
    });

    this.controlServer = new ControlHttpServer({
      host: options.host ?? cfg.controlHost,
      port: options.port ?? cfg.controlPort,
      store: this.store,
      accountManager: this.accountManager,
      onShutdownRequested: async () => {
        await this.stop();
        process.exit(0);
      },
    });
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    this.stopped = false;
    const addr = await this.controlServer.start();
    if (this.writePidFile) {
      const pidFile = getGlobalPaths(this.store.homeDir).pidFile;
      fs.writeFileSync(
        pidFile,
        JSON.stringify({ pid: process.pid, host: addr.host, port: addr.port, startedAt: new Date().toISOString() }),
        'utf8',
      );
    }

    this.accountManager.log({
      level: 'info',
      scope: 'daemon',
      message: `Jadekaninchen 守护进程已启动，控制面板: ${addr.url}`,
    });

    if (this.autoStartAccounts) {
      await this.accountManager.startAllEnabled();
    }

    return addr;
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    await this.accountManager.stopAll();
    await this.controlServer.stop();
    if (this.writePidFile) {
      const pidFile = getGlobalPaths(this.store.homeDir).pidFile;
      try {
        if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
      } catch {
        // ignore
      }
    }
  }
}
