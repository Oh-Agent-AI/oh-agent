import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CITY_ONBOARDING_COPY, cityOnboardingVisible, type CityOnboardingInput } from "../src/features/city/cityOnboardingModel.ts";

const base: CityOnboardingInput = {
  browserPreview: false, citiesLoaded: true, citiesLoading: false, citiesError: false,
  cityCount: 0, archivedCount: 0, archivesLoading: false, dismissed: false, requested: false,
};
const visible = (patch: Partial<CityOnboardingInput> = {}) => cityOnboardingVisible({ ...base, ...patch });

test("auto-prompt only when the host list succeeded and holds no City", () => {
  assert.equal(visible(), true);
  assert.equal(visible({ cityCount: 1 }), false);
  assert.equal(visible({ citiesLoaded: false }), false, "never prompt before the first successful list");
  assert.equal(visible({ citiesLoading: true }), false);
  assert.equal(visible({ citiesError: true }), false, "a failed read is not evidence of zero Cities");
  assert.equal(visible({ browserPreview: true }), false, "browser preview cannot create Cities");
});

test("later, archived Cities and archive loading suppress the auto-prompt", () => {
  assert.equal(visible({ dismissed: true }), false);
  assert.equal(visible({ archivedCount: 2 }), false);
  assert.equal(visible({ archivesLoading: true }), false);
});

test("explicit request overrides later/archives but not the safety conditions", () => {
  assert.equal(visible({ requested: true, dismissed: true, archivedCount: 3, archivesLoading: true }), true);
  assert.equal(visible({ requested: true, cityCount: 1 }), false);
  assert.equal(visible({ requested: true, citiesError: true }), false);
  assert.equal(visible({ requested: true, browserPreview: true }), false);
});

test("copy states that nothing is created until the user confirms", () => {
  assert.match(CITY_ONBOARDING_COPY.body, /取消或过期不会留下 City/);
  assert.equal(CITY_ONBOARDING_COPY.later, "稍后");
});

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("dialog is an entry to the existing lifecycle, not a parallel path", () => {
  const dialog = read("../src/features/city/CityOnboardingDialog.tsx");
  assert.match(dialog, /<CityDraftPanel/);
  assert.doesNotMatch(dialog, /creatorRequest|creator\.city\./, "dialog never calls the host itself");
  const app = read("../src/app/CreatorStudioApp.tsx");
  assert.match(app, /<CityOnboardingDialog[\s\S]*?onCreate=\{\(name, seed\) => void createCityDraft\(name, seed\)\}[\s\S]*?onCommit=\{\(\) => void commitCityDraft\(\)\}[\s\S]*?onCancel=\{\(\) => void cancelCityDraft\(\)\}/);
  assert.equal((app.match(/creator\.city\.draft\.commit/g) ?? []).length, 1, "single commit call site");
  assert.equal((app.match(/creator\.city\.draft\.create/g) ?? []).length, 1, "single create call site");
  assert.doesNotMatch(app, /useEffect\([^)]*createCityDraft/, "no effect creates a draft automatically");
});

test("install dialog and project panel guide to onboarding when no City exists", () => {
  const library = read("../src/features/library/CityGameLibraryPanel.tsx");
  assert.match(library, /CITY_ONBOARDING_COPY\.installCta/);
  assert.match(library, /closeInstall\(\); onRequestCityOnboarding\(\)/);
  assert.match(library, /citiesVersion/);
  const panel = read("../src/features/project/ProjectPanel.tsx");
  assert.match(panel, /CITY_ONBOARDING_COPY\.projectCta/);
});
