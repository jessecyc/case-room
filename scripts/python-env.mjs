// Gets the Python backend ready for the launcher: finds uv (or offers to install it) and lets uv
// install Python and the packages pinned in uv.lock into .python-env/.
//
// Nothing here may stop Case Room from opening. Every problem comes back as { reason }, and the
// launcher then starts the Node backend, which can do everything except the Python extras.
//
// Settings, from the environment or .env:
//   CASEROOM_BACKEND=node     never use the Python backend
//   CASEROOM_UV=<path>        use exactly this uv
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
const PYTHON_VERSION = "3.13";
// Its own folder, not .venv: developers keep their test tools in .venv and uv would clear them out.
const ENV_DIR = path.join(ROOT, ".python-env");
const MARKER = path.join(ENV_DIR, ".case-room-deps");
const CHOICE_FILE = path.join(ROOT, ".caseroom-backend.json");

export const pythonPath = () => path.join(ENV_DIR, ...(WINDOWS ? ["Scripts", "python.exe"] : ["bin", "python"]));

/** What the server process needs on top of the normal environment. */
export function pythonServerEnv() {
  const env = { ...process.env, PYTHONPATH: path.join(ROOT, "backend"), PYTHONUTF8: "1", PYTHONNOUSERSITE: "1" };
  delete env.PYTHONHOME; // left over from another Python, it would break this one
  return env;
}

/** Changes when the pinned packages change, but not when only Case Room's own version does. */
export function dependencyHash(lock, python = PYTHON_VERSION) {
  const text = lock.replace(/\r\n/g, "\n").replace(/(name = "case-room"\n)version = "[^"]*"\n/, "$1");
  return crypto.createHash("sha1").update(`${python}\n${text}`).digest("hex");
}

const runs = (file) => spawnSync(file, ["--version"], { stdio: "ignore", timeout: 20000 }).status === 0;

/** uv on the PATH, or where its installers put it (a fresh install is not on our PATH yet). */
export function findUv() {
  if (process.env.CASEROOM_UV) return runs(process.env.CASEROOM_UV) ? process.env.CASEROOM_UV : null;
  if (runs("uv")) return "uv";
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const places = WINDOWS
    ? [path.join(local, "Microsoft", "WinGet", "Links", "uv.exe"), ...wingetPackages(local), path.join(home, ".local", "bin", "uv.exe")]
    : ["/opt/homebrew/bin/uv", "/usr/local/bin/uv", path.join(home, ".local", "bin", "uv"), path.join(home, ".cargo", "bin", "uv")];
  return places.find((p) => fs.existsSync(p) && runs(p)) || null;
}

function wingetPackages(local) {
  const dir = path.join(local, "Microsoft", "WinGet", "Packages");
  try {
    return fs.readdirSync(dir).filter((d) => d.startsWith("astral-sh.uv_")).map((d) => path.join(dir, d, "uv.exe"));
  } catch {
    return [];
  }
}

/** The command that installs uv on this computer, or null if there is no good way to do it for the user. */
function uvInstaller() {
  if (WINDOWS) {
    return runs("winget") ? ["winget", ["install", "-e", "--id", "astral-sh.uv", "--accept-package-agreements", "--accept-source-agreements"]] : null;
  }
  if (process.platform === "darwin" && runs("brew")) return ["brew", ["install", "uv"]];
  return runs("curl") ? ["sh", ["-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"]] : null;
}

function choseNode() {
  try {
    return JSON.parse(fs.readFileSync(CHOICE_FILE, "utf8")).backend === "node";
  } catch {
    return false;
  }
}

async function getUv({ say, ask }) {
  const found = findUv();
  if (found) return { uv: found };
  if (process.env.CASEROOM_UV) return { reason: "找不到 CASEROOM_UV 指定的 uv" };
  const installer = uvInstaller();
  if (!installer || !ask) return { reason: "這台電腦沒有 uv（安裝方式見 INSTALL.md）" };
  say();
  say("新版的 AI 面試官用 Python 執行，需要一個免費的小工具 uv 來準備（約 1–2 分鐘，只有這一次）。");
  if (!(await ask("要現在安裝嗎？按 Enter 安裝；輸入 n 就繼續用原本的版本："))) {
    fs.writeFileSync(CHOICE_FILE, JSON.stringify({ backend: "node" }));
    say("好，之後都用原本的版本。想改用新版時，刪掉這個資料夾裡的 .caseroom-backend.json 再打開一次。");
    return { reason: null };
  }
  say("正在安裝 uv⋯");
  spawnSync(installer[0], installer[1], { stdio: "inherit", timeout: 10 * 60000 });
  const uv = findUv();
  return uv ? { uv } : { reason: "uv 沒有安裝成功" };
}

/**
 * @param {{ say: (s?: string) => void, ask?: (q: string) => Promise<boolean> }} io  no `ask` when nobody can answer
 * @returns {Promise<{ python?: string, reason?: string | null }>} the interpreter to use, or why there is none
 */
export async function preparePython(io) {
  if (process.env.CASEROOM_BACKEND === "node" || choseNode()) return { reason: null };
  const python = pythonPath();
  try {
    const want = dependencyHash(fs.readFileSync(path.join(ROOT, "uv.lock"), "utf8"));
    const have = fs.existsSync(MARKER) ? fs.readFileSync(MARKER, "utf8").trim() : null;
    if (have === want && fs.existsSync(python)) return { python };

    const { uv, reason } = await getUv(io);
    if (!uv) return { reason };
    io.say(have ? "正在更新 Python 套件⋯" : "第一次使用新版，正在準備 Python（約 1–2 分鐘，請不要關掉這個視窗）⋯");
    // --frozen: exactly what uv.lock says. The app itself is not installed; it runs from backend/.
    // --quiet leaves out the long list of packages; errors are still shown.
    const r = spawnSync(uv, ["sync", "--quiet", "--frozen", "--no-dev", "--no-install-project", "--python", PYTHON_VERSION, "--compile-bytecode"], {
      cwd: ROOT,
      stdio: "inherit",
      timeout: 15 * 60000,
      // Copies instead of hard links, which folders synced by OneDrive (often the Desktop) refuse.
      env: { ...process.env, UV_PROJECT_ENVIRONMENT: ENV_DIR, UV_LINK_MODE: "copy" },
    });
    if (r.status !== 0) return { reason: "Python 套件沒有安裝成功，下次打開會再試一次" };
    fs.writeFileSync(MARKER, want);
    return { python };
  } catch (e) {
    return { reason: `準備 Python 時發生問題（${e.message}）` };
  }
}
