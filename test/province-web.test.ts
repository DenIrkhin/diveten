import { describe, expect, test } from "bun:test";
import { PROVINCES, type Provinces, PUBLIC_PROVINCES } from "../src/domain/province.ts";
import { type AppPageContext, renderSettingsPage } from "../worker/app/render.ts";

function settings(provinces: Provinces): string {
  const ctx: AppPageContext = {
    lang: "en",
    url: new URL("https://diveten.com/settings"),
    railCollapsed: false,
    followedIds: [],
    province: "QC",
    provinces,
  };
  return renderSettingsPage(ctx, []);
}

describe("province choice on the Settings page", () => {
  test("is absent while only Quebec is open", () => {
    expect(settings(PUBLIC_PROVINCES)).not.toContain("province=");
  });

  test("links every open province, Quebec marked as shown", () => {
    const html = settings(PROVINCES);
    for (const code of PROVINCES) expect(html).toContain(`href="/settings?province=${code}"`);
    expect(html).toContain('href="/settings?province=QC" class="chip" aria-current="true"');
  });
});
