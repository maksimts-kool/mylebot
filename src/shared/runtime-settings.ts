import type { Db } from "../core/db.js";

const SETTINGS_ID = "global";

export type RuntimeSettings = {
  logsChannelId: string;
  trackingEnabled: boolean;
};

type SavedSettings = { logsChannelId: string | null; trackingEnabled: boolean };

function toSettings(saved: SavedSettings | null): RuntimeSettings {
  return {
    logsChannelId: saved?.logsChannelId ?? "",
    trackingEnabled: saved?.trackingEnabled ?? true,
  };
}

export class RuntimeSettingsService {
  constructor(private readonly db: Db) { }

  async get(): Promise<RuntimeSettings> {
    return toSettings(await this.db.runtimeSettings.findUnique({ where: { id: SETTINGS_ID } }));
  }

  async setLogsChannel(logsChannelId: string): Promise<RuntimeSettings> {
    return toSettings(await this.db.runtimeSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, logsChannelId },
      update: { logsChannelId },
    }));
  }

  async setTrackingEnabled(trackingEnabled: boolean): Promise<RuntimeSettings> {
    return toSettings(await this.db.runtimeSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, trackingEnabled },
      update: { trackingEnabled },
    }));
  }
}
