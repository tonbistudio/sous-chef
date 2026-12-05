import { spawn } from "node:child_process";

/**
 * The H.264 encoders exports and proxies are made with: the graphics card's
 * (NVENC), the Mac's media engine (VideoToolbox), or the processor (libx264),
 * which always works and is what the others fall back to.
 */
export type Encoder = "h264_nvenc" | "h264_videotoolbox" | "libx264";

interface Args {
  /** `quality` is on the x264 CRF scale: lower is better and a bigger file. */
  export: (quality: number) => string[];
  proxy: string[];
}

/**
 * VideoToolbox's constant quality runs the other way, 1 to 100. Matched to
 * libx264 veryfast by VMAF on synthetic 1080p60 material: 58 is at least as
 * good as CRF 21, and two steps stand for one of CRF.
 */
export const videotoolboxQuality = (crf: number) => Math.max(1, Math.min(100, Math.round(58 - 2 * (crf - 21))));

export const ENCODERS: Record<Encoder, Args> = {
  h264_nvenc: {
    export: (q) => ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", String(q), "-b:v", "0"],
    proxy: ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "27", "-b:v", "0", "-bf", "0"],
  },
  h264_videotoolbox: {
    export: (q) => ["-c:v", "h264_videotoolbox", "-profile:v", "high", "-q:v", String(videotoolboxQuality(q))],
    proxy: ["-c:v", "h264_videotoolbox", "-profile:v", "high", "-q:v", String(videotoolboxQuality(24)), "-bf", "0"],
  },
  libx264: {
    export: (q) => ["-c:v", "libx264", "-preset", "veryfast", "-crf", String(q)],
    proxy: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-bf", "0"],
  },
};

/** Hardware encoders in the order they are preferred. */
const HARDWARE: Encoder[] = ["h264_nvenc", "h264_videotoolbox"];

/**
 * Tried with a real short encode using the settings exports use, because being
 * listed is not proof: an Intel Mac lists VideoToolbox but refuses constant
 * quality.
 */
function encodes(encoder: Encoder): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=256x256:d=0.1", ...ENCODERS[encoder].export(21), "-pix_fmt", "yuv420p", "-f", "null", "-"],
      { windowsHide: true, stdio: "ignore" },
    );
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

export async function pickEncoder(works: (encoder: Encoder) => Promise<boolean> = encodes): Promise<Encoder> {
  for (const encoder of HARDWARE) if (await works(encoder)) return encoder;
  return "libx264";
}

let best: Promise<Encoder> | null = null;
/** The encoder this computer uses, worked out once. */
export function bestEncoder(): Promise<Encoder> {
  best ??= pickEncoder();
  return best;
}
