// City Onboarding（F16）：只决定"何时提示"，不创建 City。创建与注册仍走既有
// creator.city.draft.create → creator.city.draft.commit 生命周期，不引入平行状态。
// 规格：docs/CITY_ONBOARDING_SPEC_2026-12-07.md
export type CityOnboardingInput = Readonly<{
  browserPreview: boolean;
  /** creator.city.list 至少成功返回过一次。 */
  citiesLoaded: boolean;
  citiesLoading: boolean;
  citiesError: boolean;
  /** 已注册（active）City 数量。 */
  cityCount: number;
  /** 已归档 City 数量；归档列表未读到时传 0。 */
  archivedCount: number;
  /** 归档列表正在读取：自动提示等它读完，避免先弹后收。 */
  archivesLoading: boolean;
  /** 本次 Studio 启动内用户已点「稍后」。 */
  dismissed: boolean;
  /** 用户从安装对话框/项目面板显式请求。 */
  requested: boolean;
}>;

export const CITY_ONBOARDING_COPY = Object.freeze({
  title: "创建你的第一个 City",
  body: "你的电脑上还没有 City。游戏要安装到 City 里才能运行。创建后才会注册；取消或过期不会留下 City。",
  defaultName: "我的 City",
  later: "稍后",
  installCta: "先创建我的 City…",
  projectCta: "创建我的 City…",
});

export function cityOnboardingVisible(input: CityOnboardingInput): boolean {
  if (input.browserPreview) return false;
  if (!input.citiesLoaded || input.citiesLoading || input.citiesError) return false;
  if (input.cityCount !== 0) return false;
  if (input.requested) return true;
  return !input.dismissed && !input.archivesLoading && input.archivedCount === 0;
}
