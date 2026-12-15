import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { promisify } from "util";
import { logger } from "../../lib/logger";

const execFileAsync = promisify(execFile);

export async function transcribeTelegramVoice(fileId: string): Promise<{
  ok: boolean;
  transcript?: string;
  error?: string;
}> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const whisperCli = process.env.WHISPER_CLI_PATH;
  const whisperModel = process.env.WHISPER_MODEL_PATH;

  if (!token) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN not configured" };
  }
  if (!whisperCli || !whisperModel || !fs.existsSync(whisperCli) || !fs.existsSync(whisperModel)) {
    return {
      ok: false,
      error:
        "Voice note received, but local whisper.cpp (WHISPER_CLI_PATH / WHISPER_MODEL_PATH) is not configured yet. Please send text or configure whisper.cpp.",
    };
  }

  let tmpPath = "";
  try {
    const fileMetaRes = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const metaJson: any = await fileMetaRes.json();
    const filePath = metaJson?.result?.file_path;
    if (!metaJson?.ok || !filePath) {
      return { ok: false, error: "Failed to resolve Telegram voice file" };
    }

    const dlRes = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
    if (!dlRes.ok) return { ok: false, error: "Failed to download Telegram voice file" };

    const buf = Buffer.from(await dlRes.arrayBuffer());
    tmpPath = path.join(os.tmpdir(), `bb-voice-${Date.now()}.ogg`);
    fs.writeFileSync(tmpPath, buf);

    const { stdout } = await execFileAsync(whisperCli, ["-m", whisperModel, "-f", tmpPath, "-nt"], {
      timeout: 60_000,
    });
    const transcript = stdout.trim();
    if (!transcript) {
      return { ok: false, error: "Could not transcribe any speech from voice note" };
    }
    return { ok: true, transcript };
  } catch (err: any) {
    logger.warn({ err }, "[VoiceTranscription] Failed");
    return { ok: false, error: err?.message || "Voice transcription error" };
  } finally {
    if (tmpPath && fs.existsSync(tmpPath)) {
      fs.unlinkSync(tmpPath);
    }
  }
}
