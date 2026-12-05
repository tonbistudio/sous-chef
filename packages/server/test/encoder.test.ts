import { describe, expect, it } from "vitest";
import { ENCODERS, pickEncoder, videotoolboxQuality, type Encoder } from "../src/encoder.js";

const pick = (...working: Encoder[]) => pickEncoder(async (e) => working.includes(e));

describe("encoder choice", () => {
  it("prefers the graphics card, then the Mac's media engine, then the processor", async () => {
    expect(await pick("h264_nvenc", "h264_videotoolbox")).toBe("h264_nvenc");
    expect(await pick("h264_videotoolbox")).toBe("h264_videotoolbox");
    expect(await pick()).toBe("libx264");
  });

  it("maps CRF onto VideoToolbox's scale, where higher is better", () => {
    expect(videotoolboxQuality(21)).toBe(58);
    expect(videotoolboxQuality(18)).toBe(64);
    expect(videotoolboxQuality(26)).toBe(48);
    expect(videotoolboxQuality(0)).toBe(100);
    expect(videotoolboxQuality(90)).toBe(1);
    expect(ENCODERS.h264_videotoolbox.export(21).join(" ")).toBe("-c:v h264_videotoolbox -profile:v high -q:v 58");
  });

  it("makes proxies without B-frames on every encoder", () => {
    for (const [name, args] of Object.entries(ENCODERS)) {
      expect(args.proxy.slice(0, 2)).toEqual(["-c:v", name]);
      expect(args.proxy.join(" ")).toMatch(/ -bf 0$/);
    }
  });

  it("leaves the other encoders' settings as they were", () => {
    expect(ENCODERS.libx264.export(21).join(" ")).toBe("-c:v libx264 -preset veryfast -crf 21");
    expect(ENCODERS.h264_nvenc.export(21).join(" ")).toBe("-c:v h264_nvenc -preset p5 -rc vbr -cq 21 -b:v 0");
  });
});
