import { MusicError } from "../types/music.js";

const ONE_HOUR_MS = 3_600_000;
const MM_SS_REGEX = /^(\d{1,3}):(\d{2})$/;
const HH_MM_SS_REGEX = /^(\d{1,2}):(\d{2}):(\d{2})$/;

export function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${minutes}:${pad(seconds)}`;
}

/**
 * Parses a seek timestamp into exact milliseconds.
 * - Accepts `MM:SS` for all seekable tracks (e.g. `1:30`, `0:45`, `12:05`).
 * - Also accepts `HH:MM:SS` when the track duration is greater than 1 hour.
 */
export function parseSeekTimestamp(input: string, durationMs: number): number {
  const trimmed = input.trim();
  const supportsHours = durationMs > ONE_HOUR_MS;

  const hhMatch = HH_MM_SS_REGEX.exec(trimmed);
  if (hhMatch) {
    if (!supportsHours) {
      throw new MusicError(
        "INVALID_TIMESTAMP",
        `This track is ${formatTimestamp(durationMs)} long — use \`MM:SS\` format (e.g. \`1:30\`). \`HH:MM:SS\` is only valid for tracks longer than 1 hour.`,
      );
    }

    const hours = Number.parseInt(hhMatch[1]!, 10);
    const minutes = Number.parseInt(hhMatch[2]!, 10);
    const seconds = Number.parseInt(hhMatch[3]!, 10);

    if (minutes >= 60 || seconds >= 60) {
      throw new MusicError(
        "INVALID_TIMESTAMP",
        `Invalid timestamp "${trimmed}". Minutes and seconds must be between 00 and 59.`,
      );
    }

    const targetMs = (hours * 3600 + minutes * 60 + seconds) * 1000;
    if (targetMs >= durationMs) {
      throw new MusicError(
        "TIMESTAMP_OUT_OF_RANGE",
        `Timestamp \`${formatTimestamp(targetMs)}\` exceeds the track duration (\`${formatTimestamp(durationMs)}\`).`,
      );
    }
    return targetMs;
  }

  const mmMatch = MM_SS_REGEX.exec(trimmed);
  if (mmMatch) {
    const minutes = Number.parseInt(mmMatch[1]!, 10);
    const seconds = Number.parseInt(mmMatch[2]!, 10);

    if (seconds >= 60) {
      throw new MusicError(
        "INVALID_TIMESTAMP",
        `Invalid timestamp "${trimmed}". Seconds must be between 00 and 59.`,
      );
    }

    const targetMs = (minutes * 60 + seconds) * 1000;
    if (targetMs >= durationMs) {
      throw new MusicError(
        "TIMESTAMP_OUT_OF_RANGE",
        `Timestamp \`${formatTimestamp(targetMs)}\` exceeds the track duration (\`${formatTimestamp(durationMs)}\`).`,
      );
    }
    return targetMs;
  }

  const hint = supportsHours
    ? "Use `MM:SS` (e.g. `2:45`) or `HH:MM:SS` (e.g. `1:15:30`)."
    : "Use `MM:SS` format (e.g. `1:30` or `0:45`).";

  throw new MusicError("INVALID_TIMESTAMP", `Invalid timestamp "${trimmed}". ${hint}`);
}
