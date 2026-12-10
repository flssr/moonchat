import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConversationKey } from '../types.js';

export function resolveHomeDir(override?: string): string {
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const envHome = process.env.JADEKANINCHEN_HOME?.trim();
  if (envHome) {
    return path.resolve(envHome);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Jadekaninchen');
  }
  return path.join(os.homedir(), '.jadekaninchen');
}

export function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function getGlobalPaths(homeDir: string) {
  return {
    homeDir,
    configFile: path.join(homeDir, 'config.json'),
    accountsFile: path.join(homeDir, 'accounts.json'),
    presetsFile: path.join(homeDir, 'presets.json'),
    pidFile: path.join(homeDir, 'daemon.pid'),
    logFile: path.join(homeDir, 'daemon.log'),
    accountsDir: path.join(homeDir, 'accounts'),
  };
}

export function getAccountPaths(homeDir: string, accountId: string) {
  const safeId = sanitizeSegment(accountId);
  const root = path.join(homeDir, 'accounts', safeId);
  const memoryDir = path.join(root, 'memory');
  const rawDir = path.join(memoryDir, 'raw');
  const conversationsDir = path.join(memoryDir, 'conversations');
  const workspacesDir = path.join(root, 'workspaces');
  const personasDir = path.join(root, 'personas');

  return {
    root,
    secretsFile: path.join(root, 'secrets.json'),
    syncCursorsFile: path.join(root, 'sync-cursors.json'),
    sessionsFile: path.join(root, 'sessions.json'),
    // Phase 1 reserved locations:
    moodFile: path.join(root, 'mood.json'),
    proactiveStateFile: path.join(root, 'proactive-state.json'),
    personasDir,
    memoryDir,
    selfMemoryFile: path.join(memoryDir, 'self', 'MEMORY.md'),
    rawDir,
    conversationsDir,
    workspacesDir,
    rawFileFor: (convKey: ConversationKey) =>
      path.join(rawDir, `${sanitizeSegment(convKey)}.jsonl`),
    workspaceDirFor: (convKey: ConversationKey) =>
      path.join(workspacesDir, sanitizeSegment(convKey)),
  };
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}
