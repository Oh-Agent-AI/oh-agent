import type { CityDraft } from "../../contracts/cityLifecycle";
import { CityDraftPanel } from "./CityDraftPanel";
import { CITY_ONBOARDING_COPY } from "./cityOnboardingModel";

// 只是既有 City 生命周期（草稿 → 首次保存并注册）的一个入口：所有动作都经由
// 父组件传入的 onCreate / onCommit / onCancel，本组件不直接访问 Host。
export function CityOnboardingDialog(props: Readonly<{
  draft: CityDraft | null;
  busy: boolean;
  browserPreview: boolean;
  message: string;
  onCreate: (name: string, seed: number) => void;
  onCommit: () => void;
  onCancel: () => void;
  onLater: () => void;
}>) {
  const { draft, busy, browserPreview, message, onCreate, onCommit, onCancel, onLater } = props;
  return <div className="install-dialog-backdrop"><section className="install-dialog city-onboarding-dialog" role="dialog" aria-modal="true" aria-labelledby="city-onboarding-title" aria-describedby="city-onboarding-body">
    <div className="install-dialog-heading"><div><span className="welcome-kicker">FIRST CITY</span><h2 id="city-onboarding-title">{CITY_ONBOARDING_COPY.title}</h2></div>
      <button className="secondary" disabled={busy} onClick={onLater}>{CITY_ONBOARDING_COPY.later}</button></div>
    <p id="city-onboarding-body">{CITY_ONBOARDING_COPY.body}</p>
    <CityDraftPanel draft={draft} busy={busy} browserPreview={browserPreview} defaultName={CITY_ONBOARDING_COPY.defaultName} onCreate={onCreate} onCommit={onCommit} onCancel={onCancel} />
    {message && <p className="muted" role="status">{message}</p>}
  </section></div>;
}
