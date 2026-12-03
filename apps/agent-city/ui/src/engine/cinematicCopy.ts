import type { CityModel } from "../cityModel";
import type { CinematicCard } from "./cityCinematic";
import { MIAMI_CINEMA_CONTENT_V1 } from "./cityCinematicData";

/** Pure copy shared by the foreground tour and the isolated export Worker. */
export function cinematicCopy(model: CityModel, card: CinematicCard, locale: "en" | "zh-Hans") {
  const en = locale === "en";
  const phrases = MIAMI_CINEMA_CONTENT_V1.copy;
  const tokens = model.stats.tokensTotal.toLocaleString(en ? "en-US" : "zh-CN");
  const windowLabel = en ? model.windowLabel.replace(/^最近 (\d+) 天$/, "Last $1 days").replace(/^(\d+) 天$/, "$1 days") : model.windowLabel;
  if (card.kind === "title") return { eyebrow: phrases.eyebrow,
    title: phrases.titleLine[locale].replace("{count}", `${model.stats.renderedSessions}`),
    subtitle: `${windowLabel} · ${tokens} tokens` };
  if (card.kind === "district") return { eyebrow: phrases.districtEyebrow[locale],
    title: card.text, subtitle: `${card.detail ?? ""}${phrases.districtSessionsSuffix[locale]}` };
  return { title: tokens, subtitle: `${model.districts.length}${phrases.finaleTail[locale]}` };
}
