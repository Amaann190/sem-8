import net from "node:net";
import { isLocalHost } from "./guards";

/** Every variable that switches an outbound service on. They are set to "" (not deleted) so a .env cannot restore them. */
export const OUTBOUND_VARIABLES = [
  "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_WEBHOOK_SECRET",
  "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID",
  "OPENAI_API_KEY", "OPENROUTER_API_KEY", "AI_PROVIDER", "OLLAMA_BASE_URL", "OLLAMA_HOST",
  "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "RESEND_API_KEY", "SENDGRID_API_KEY",
  "CRON_SECRET", "MIGRATE_DB_FILES",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy",
] as const;

export function blankOutboundVariables(env: Record<string, string | undefined>): void {
  for (const name of OUTBOUND_VARIABLES) env[name] = "";
}

/**
 * The second lock behind the blank variables: every TCP connection of this process (pg, fetch, http, https and any
 * SDK end up in Socket.connect) is refused unless it goes to this machine on an allowed port.
 * Returns `allow` to add a port and `restore` to undo the patch.
 */
export function restrictNetwork(ports: number[]): { allow: (port: number) => void; restore: () => void } {
  const allowed = new Set(ports);
  const original = net.Socket.prototype.connect;

  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: any[]): net.Socket {
    // Internal callers pass one normalized array, public callers pass (options), (port, host) or (path).
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const target =
      typeof first === "object" && first !== null
        ? { port: Number(first.port), host: String(first.host ?? "localhost"), path: first.path }
        : { port: Number(first), host: typeof args[1] === "string" ? args[1] : "localhost", path: undefined };
    if (target.path || !isLocalHost(target.host) || !allowed.has(target.port)) {
      const where = target.path ? String(target.path) : `${target.host}:${target.port}`;
      throw new Error(`Demo seed: blocked a network connection to ${where}`);
    }
    return (original as any).apply(this, args);
  } as typeof original;

  return {
    allow: (port) => void allowed.add(port),
    restore: () => {
      net.Socket.prototype.connect = original;
    },
  };
}
