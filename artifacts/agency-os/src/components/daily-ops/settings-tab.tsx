import { Bot, Plus, Trash2 } from "lucide-react";
import type { DailyOpsSettings, NewRecipient, Recipient } from "./types";

export interface DailyOpsSettingsTabProps {
  settingsData: DailyOpsSettings | null;
  recipients: Recipient[];
  newRecip: NewRecipient;
  testChatId: string;
  busy: boolean;
  onNewRecip: (v: NewRecipient) => void;
  onTestChatId: (v: string) => void;
  onUpdateSettings: (patch: Record<string, boolean>) => void;
  onTestTelegram: () => void;
  onAddRecipient: (e: React.FormEvent) => void;
  onRemoveRecipient: (r: Recipient) => void;
}

export function DailyOpsSettingsTab({
  settingsData, recipients, newRecip, testChatId, busy, onNewRecip, onTestChatId, onUpdateSettings, onTestTelegram, onAddRecipient, onRemoveRecipient,
}: DailyOpsSettingsTabProps) {
  return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-card rounded-xl border p-4 space-y-4">
          <h2 className="font-semibold flex items-center gap-2">
            <Bot className="h-4 w-4 text-primary" /> Scheduler &amp; Channel Configuration
          </h2>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between p-2.5 rounded bg-muted/40">
              <span>Telegram Bot (@AgencyBot)</span>
              <span className={settingsData?.credentialsStatus?.telegramConfigured ? "text-emerald-700 dark:text-emerald-400 font-semibold" : "text-amber-700 dark:text-amber-400"}>
                {settingsData?.credentialsStatus?.telegramConfigured ? "Configured on Server" : "Missing TELEGRAM_BOT_TOKEN"}
              </span>
            </div>
            <div className="flex items-center justify-between p-2.5 rounded bg-muted/40">
              <span>Meta WhatsApp Business Cloud API</span>
              <span className={settingsData?.credentialsStatus?.whatsappConfigured ? "text-emerald-700 dark:text-emerald-400 font-semibold" : "text-muted-foreground"}>
                {settingsData?.credentialsStatus?.whatsappConfigured ? "Configured on Server" : "Add WHATSAPP_ACCESS_TOKEN & PHONE_NUMBER_ID in .env"}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(settingsData?.settings?.schedulerEnabled)}
                onChange={(e) => onUpdateSettings({ schedulerEnabled: e.target.checked })}
              />
              <span>Auto 7:00 PM IST Cron</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(settingsData?.settings?.telegramEnabled)}
                onChange={(e) => onUpdateSettings({ telegramEnabled: e.target.checked })}
              />
              <span>Telegram Delivery</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(settingsData?.settings?.whatsappEnabled)}
                onChange={(e) => onUpdateSettings({ whatsappEnabled: e.target.checked })}
              />
              <span>WhatsApp Cloud API</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(settingsData?.settings?.aiSummaryEnabled)}
                onChange={(e) => onUpdateSettings({ aiSummaryEnabled: e.target.checked })}
              />
              <span>Optional AI Summary</span>
            </label>
          </div>

          <div className="pt-3 border-t space-y-2">
            <label htmlFor="daily-ops-test-chat" className="text-xs font-medium block">Test @AgencyBot Delivery (Enter your Telegram Chat ID)</label>
            <div className="flex gap-2">
              <input id="daily-ops-test-chat" aria-label="Telegram chat ID"
                type="text"
                placeholder="e.g. 123456789"
                value={testChatId}
                onChange={(e) => onTestChatId(e.target.value)}
                className="flex-1 px-3 py-1.5 rounded-lg border bg-background text-sm"
              />
              <button
                onClick={onTestTelegram}
                disabled={busy}
                className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium"
              >
                Send Test
              </button>
            </div>
          </div>
        </div>

        <div className="bg-card rounded-xl border p-4 space-y-4">
          <h2 className="font-semibold">Management Recipients</h2>
          <form onSubmit={onAddRecipient} className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
            <input aria-label="Manager Name"
              type="text"
              placeholder="Manager Name"
              value={newRecip.name}
              onChange={(e) => onNewRecip({ ...newRecip, name: e.target.value })}
              required
              className="px-3 py-1.5 rounded-lg border bg-background"
            />
            <select aria-label="Delivery channel"
              value={newRecip.channel}
              onChange={(e) => onNewRecip({ ...newRecip, channel: e.target.value })}
              className="px-3 py-1.5 rounded-lg border bg-background"
            >
              <option value="TELEGRAM">Telegram</option>
              <option value="WHATSAPP">WhatsApp</option>
              <option value="BOTH">Both</option>
            </select>
            {(newRecip.channel === "TELEGRAM" || newRecip.channel === "BOTH") && (
              <input aria-label="Telegram Chat ID"
                type="text"
                placeholder="Telegram Chat ID"
                value={newRecip.telegramChatId}
                onChange={(e) => onNewRecip({ ...newRecip, telegramChatId: e.target.value })}
                className="px-3 py-1.5 rounded-lg border bg-background sm:col-span-2"
              />
            )}
            {(newRecip.channel === "WHATSAPP" || newRecip.channel === "BOTH") && (
              <input aria-label="WhatsApp phone"
                type="text"
                placeholder="WhatsApp Phone (+91...)"
                value={newRecip.whatsappPhone}
                onChange={(e) => onNewRecip({ ...newRecip, whatsappPhone: e.target.value })}
                className="px-3 py-1.5 rounded-lg border bg-background sm:col-span-2"
              />
            )}
            <button
              type="submit"
              disabled={busy}
              className="sm:col-span-2 py-2 rounded-lg bg-primary text-primary-foreground font-medium flex items-center justify-center gap-1"
            >
              <Plus className="h-4 w-4" /> Add Recipient
            </button>
          </form>

          <div className="space-y-2">
            {recipients.map((r) => (
              <div key={r.id} className="flex items-center justify-between p-2.5 rounded-lg border text-xs">
                <div>
                  <div className="font-medium">
                    {r.name} ({r.channel})
                  </div>
                  <div className="text-muted-foreground">
                    {r.telegramChatId ? `TG: ${r.telegramChatId}` : ""} {r.whatsappPhone ? `WA: ${r.whatsappPhone}` : ""}
                  </div>
                </div>
                <button
                  onClick={() => onRemoveRecipient(r)}
                  disabled={busy}
                  title="Remove recipient"
                  aria-label={`Remove ${r.name}`}
                  className="p-1.5 text-destructive hover:bg-destructive/10 rounded"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
  );
}
