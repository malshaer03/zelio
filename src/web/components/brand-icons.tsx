import { Cpu, FileCode2, SquareTerminal } from "lucide-react";
import claudeLogo from "../assets/logos/claude.svg?inline";
import codexLightLogo from "../assets/logos/codex-light.png?inline";
import codexDarkLogo from "../assets/logos/codex-dark.png?inline";
import geminiLogo from "../assets/logos/gemini.svg?inline";
import openaiLogo from "../assets/logos/openai.svg?inline";
import piLogo from "../assets/logos/pi.svg?inline";

const LOGOS: Record<string, string> = {
  claude: claudeLogo,
  gemini: geminiLogo,
  openai: openaiLogo,
  pi: piLogo,
};

const HARNESS_BRANDS: Record<string, string> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  pi: "pi",
};

export function HarnessIcon({ harness, className }: { harness: string; className?: string }) {
  const brand = HARNESS_BRANDS[harness.trim().toLowerCase()];
  if (!brand) return <FileCode2 className={className ?? "size-3.5 shrink-0"} aria-hidden="true" />;
  if (brand === "opencode") {
    return (
      <SquareTerminal
        className={className ?? "size-3.5 shrink-0"}
        data-brand="opencode"
        aria-hidden="true"
      />
    );
  }
  if (brand === "codex") {
    return (
      <span className={className ?? "size-3.5 shrink-0"} data-brand={brand} aria-hidden="true">
        <img
          alt=""
          data-brand="codex"
          src={codexLightLogo}
          className="codex-brand-icon codex-brand-icon--light"
        />
        <img
          alt=""
          data-brand="codex"
          src={codexDarkLogo}
          className="codex-brand-icon codex-brand-icon--dark"
        />
      </span>
    );
  }
  return (
    <img
      alt=""
      src={LOGOS[brand]}
      data-brand={brand}
      className={className ?? "size-3.5 shrink-0"}
      aria-hidden="true"
    />
  );
}

export function modelBrand(model: string): "openai" | "claude" | "gemini" | null {
  const id = model.trim().toLowerCase();
  const separator = id.lastIndexOf("/");
  const provider = separator >= 0 ? id.slice(0, separator) : "";
  const modelName = separator >= 0 ? id.slice(separator + 1) : id;
  if (provider === "openai" || /^(gpt-|o[1-9](?:-|$)|chatgpt-|openai-)/.test(modelName))
    return "openai";
  if (provider === "anthropic" || /claude|\b(haiku|sonnet|opus)\b/.test(modelName)) return "claude";
  if (["google", "google-ai"].includes(provider) || modelName.startsWith("gemini-"))
    return "gemini";
  return null;
}

export function ModelIcon({ model, className }: { model: string; className?: string }) {
  const brand = modelBrand(model);
  if (!brand) return <Cpu className={className ?? "size-4 shrink-0"} aria-hidden="true" />;
  return (
    <img
      alt=""
      src={LOGOS[brand]}
      data-brand={brand}
      className={className ?? "size-4 shrink-0"}
      aria-hidden="true"
    />
  );
}
