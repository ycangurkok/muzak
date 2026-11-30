export interface UpdateCheckResult {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string | null;
}

const DEFAULT_RELEASES_API = "https://api.github.com/repos/ycangurkok/muzak/releases/latest";

function parseSemverParts(version: string): [number, number, number] | null {
  const cleaned = version.trim().replace(/^v/i, "").split("-")[0] ?? "";
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return [
    Number.parseInt(match[1]!, 10),
    Number.parseInt(match[2]!, 10),
    Number.parseInt(match[3]!, 10),
  ];
}

export function compareSemver(current: string, latest: string): boolean {
  const cur = parseSemverParts(current);
  const lat = parseSemverParts(latest);
  if (!cur || !lat) return false;

  for (let i = 0; i < 3; i++) {
    if (lat[i]! > cur[i]!) return true;
    if (lat[i]! < cur[i]!) return false;
  }
  return false;
}

export async function checkForUpdate(
  currentVersion: string,
  fetchFn: typeof fetch = fetch,
  apiUrl = DEFAULT_RELEASES_API,
): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);

  try {
    const res = await fetchFn(apiUrl, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `muzak-standalone/${currentVersion}`,
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        updateAvailable: false,
        currentVersion,
        latestVersion: null,
        releaseUrl: null,
      };
    }

    const payload = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
    const latestVersion =
      typeof payload.tag_name === "string" && payload.tag_name.trim()
        ? payload.tag_name.trim()
        : null;
    const releaseUrl =
      typeof payload.html_url === "string" && payload.html_url.trim()
        ? payload.html_url.trim()
        : null;

    return {
      updateAvailable: latestVersion !== null && compareSemver(currentVersion, latestVersion),
      currentVersion,
      latestVersion,
      releaseUrl,
    };
  } catch {
    return {
      updateAvailable: false,
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}
