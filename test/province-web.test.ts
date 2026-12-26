import { describe, expect, test } from "bun:test";
import { PROVINCES, type Provinces, PUBLIC_PROVINCES } from "../src/domain/province.ts";
import { type AppPageContext, renderMeetsPage, renderSettingsPage } from "../worker/app/render.ts";

function context(over: Partial<AppPageContext>): AppPageContext {
  return {
    lang: "en",
    url: new URL("https://diveten.com/settings"),
    railCollapsed: false,
    followedIds: [],
    province: "QC",
    provinces: PROVINCES,
    ...over,
  };
}

function settings(provinces: Provinces): string {
  return renderSettingsPage(context({ provinces }), []);
}

function emptyMeets(over: Partial<AppPageContext>): string {
  const state = { query: "", sort: "dates", dir: "desc", level: null, earlierSeasons: false };
  return renderMeetsPage(context(over), [], state as Parameters<typeof renderMeetsPage>[2]);
}

describe("an empty meets list", () => {
  test("names a chosen province other than Quebec, in the page's language", () => {
    expect(emptyMeets({ province: "ON" })).toContain("No Ontario meets published yet.");
    expect(emptyMeets({ province: "ON", lang: "fr" })).toContain(
      "Aucune compétition publiée en Ontario pour l&#39;instant.",
    );
    expect(emptyMeets({ province: "MB", lang: "fr" })).toContain("publiée au Manitoba pour");
    expect(emptyMeets({})).toContain("No published meets.");
  });
});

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
