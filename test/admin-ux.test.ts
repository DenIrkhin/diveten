import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { renderAdminPage } from "../worker/admin/page.ts";
import { ADMIN_TEXT } from "../worker/i18n.ts";

const adminScript = readFileSync(resolve(__dirname, "../web/public/admin/admin.js"), "utf-8");
const adminCss = readFileSync(resolve(__dirname, "../web/public/admin/admin.css"), "utf-8");

type Listener = (event: Record<string, unknown>) => unknown;

class FakeElement {
  tagName: string;
  id = "";
  className = "";
  children: FakeElement[] = [];
  value = "";
  type = "";
  name = "";
  checked = false;
  disabled = false;
  title = "";
  open = false;
  hidden = false;
  isConnected = true;
  focused = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  parent: FakeElement | null = null;
  classList = {
    add: () => {},
    remove: () => {},
  };
  private ownText = "";

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }

  set textContent(value: string) {
    this.ownText = value;
    this.children = [];
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") this.id = value;
    if (name === "class") this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.appendChild(node);
  }

  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
    this.isConnected = false;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((f) => f !== fn),
    );
  }

  async dispatch(
    type: string,
    event: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    for (const fn of [...(this.listeners.get(type) ?? [])]) await fn(event);
    return event;
  }

  async click(): Promise<unknown> {
    let result: unknown;
    await this.dispatch("click", {
      preventDefault: () => {},
      detail: 1,
      set result(value: unknown) {
        result = value;
      },
    });
    return result;
  }

  focus(): void {
    this.focused = true;
  }

  select(): void {}

  showModal(): void {
    this.open = true;
  }

  close(): void {
    this.open = false;
    void this.dispatch("close", {});
  }

  querySelector(): null {
    return null;
  }

  querySelectorAll(): FakeElement[] {
    return [];
  }

  contains(): boolean {
    return false;
  }
}

interface FetchCall {
  url: string;
  init?: { method?: string; body?: string };
}

interface AdminApi {
  fillClubOptions: (clubs: Array<{ id: string; code: string; name: string }>) => void;
  initClubMerge: () => void;
  renderClubMerges: (merges: Array<Record<string, unknown>>) => void;
  renderMerges: (merges: Array<Record<string, unknown>>) => void;
  initClubUndoDialog: () => void;
  buildMeetRow: (m: Record<string, unknown>, dates: string) => FakeElement;
  buildCandidateCard: (c: Record<string, unknown>) => FakeElement;
  openMeetChecksDialog: (m: Record<string, unknown>, opener: FakeElement) => Promise<void>;
  loadState: () => Promise<boolean>;
}

function makeEnv(lang: "fr" | "en", reply: Record<string, unknown> = {}) {
  const registry = new Map<string, FakeElement>();
  const adminText = new FakeElement("script");
  adminText.textContent = JSON.stringify(ADMIN_TEXT[lang]);
  const document = {
    documentElement: { lang },
    getElementById: (id: string) => (id === "admin-text" ? adminText : (registry.get(id) ?? null)),
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const calls: FetchCall[] = [];
  const fetchStub = async (url: string, init?: FetchCall["init"]) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        meets: [],
        held: [],
        candidates: [],
        counts: { open: 0, held: 0 },
        clubs: [],
        merges: [],
        ...reply,
      }),
    };
  };
  const api = runInNewContext(
    `${adminScript}\n;({ fillClubOptions, initClubMerge, renderClubMerges, renderMerges, initClubUndoDialog, initMeetUnpublishDialog, buildMeetRow, buildCandidateCard, openMeetChecksDialog, loadState });`,
    {
      document,
      fetch: fetchStub,
      location: { href: "https://example.test/admin/matches" },
      URL,
      console,
      setTimeout,
      clearTimeout,
    },
  ) as AdminApi;
  const el = (tag: string, id: string): FakeElement => {
    const node = new FakeElement(tag);
    node.id = id;
    registry.set(id, node);
    return node;
  };
  const mergeCalls = () =>
    calls.filter((c) => c.url === "/admin/api/clubs/merge" && c.init?.method === "POST");
  const publishCalls = () =>
    calls.filter((c) => /\/publish$/.test(c.url) && c.init?.method === "POST");
  const undoCalls = () =>
    calls.filter(
      (c) => /^\/admin\/api\/club-merges\/\d+\/undo$/.test(c.url) && c.init?.method === "POST",
    );
  return { api, el, calls, mergeCalls, publishCalls, undoCalls };
}

function findAll(root: FakeElement, pred: (node: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = [];
  const walk = (node: FakeElement) => {
    if (pred(node)) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
}

function commandEvent(command: string) {
  return {
    command,
    defaultPrevented: false,
    preventDefault(this: { defaultPrevented: boolean }) {
      this.defaultPrevented = true;
    },
  };
}

const CLUBS = [
  { id: "club-lsl", code: "LSL", name: "Les Sauteurs du Lac" },
  { id: "club-pbl", code: "PBL", name: "Pointe Bleue" },
  { id: "club-nor", code: "NOR", name: "Nordiques" },
];
const LSL_LABEL = "Les Sauteurs du Lac (LSL)";
const PBL_LABEL = "Pointe Bleue (PBL)";
const MEET_SLUG = "a".repeat(64);

function clubEnv(lang: "fr" | "en") {
  const env = makeEnv(lang);
  const from = env.el("input", "from-club-input");
  const to = env.el("input", "to-club-input");
  const options = env.el("datalist", "merge-clubs-options");
  const dialog = env.el("dialog", "merge-clubs-dialog");
  const title = env.el("h2", "merge-clubs-title");
  const fromLine = env.el("p", "merge-clubs-from");
  const toLine = env.el("p", "merge-clubs-to");
  const confirm = env.el("button", "merge-clubs-confirm");
  return { ...env, from, to, options, dialog, title, fromLine, toLine, confirm };
}

const publishedMeet = {
  slug: MEET_SLUG,
  name: "Invitation d'automne 2026",
  venue: "Piscine Olympique",
  city: "Laval",
  source: "Source web",
  startDate: "2026-12-04",
  endDate: "2026-12-06",
  events: 10,
  dives: 20,
  problems: 0,
  checks: {},
  published: true,
  edited: false,
};

describe("Club merge asks first", () => {
  test("case 1: dialog names both clubs and nothing posts before confirming", async () => {
    const env = clubEnv("fr");
    env.api.fillClubOptions(CLUBS);
    const values = env.options.children.map((o) => o.value);
    console.log(`case1 options=${JSON.stringify(values)}`);
    expect(values).toHaveLength(3);
    const narrowed = values.filter((v) => v.toLowerCase().includes("lsl"));
    console.log(`case1 datalist match for "lsl" = ${JSON.stringify(narrowed)}`);
    expect(narrowed).toEqual([LSL_LABEL]);

    env.from.value = LSL_LABEL;
    env.to.value = PBL_LABEL;
    env.api.initClubMerge();
    const show = commandEvent("show-modal");
    await env.dialog.dispatch("command", show);
    console.log(`case1 command defaultPrevented=${show.defaultPrevented}`);
    expect(show.defaultPrevented).toBe(false);
    console.log(`case1 heading=${env.title.textContent}`);
    expect(env.title.textContent).toBe(`Fusionner les clubs\u00A0: ${LSL_LABEL} → ${PBL_LABEL}`);
    expect(env.fromLine.textContent.startsWith(ADMIN_TEXT.fr.fromClub)).toBe(true);
    expect(env.toLine.textContent.startsWith(ADMIN_TEXT.fr.toClub)).toBe(true);
    console.log(
      `case1 lines from=${env.fromLine.textContent} | to=${env.toLine.textContent} mergeCalls=${env.mergeCalls().length}`,
    );
    expect(env.mergeCalls()).toHaveLength(0);

    await env.dialog.dispatch("close", {});
    await env.confirm.click();
    console.log(`case1 after Annuler/close mergeCalls=${env.mergeCalls().length}`);
    expect(env.mergeCalls()).toHaveLength(0);

    const showAgain = commandEvent("show-modal");
    await env.dialog.dispatch("command", showAgain);
    expect(showAgain.defaultPrevented).toBe(false);
    await env.confirm.click();
    const posts = env.mergeCalls();
    console.log(`case1 after confirm posts=${JSON.stringify(posts.map((p) => p.init?.body))}`);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.init?.body).toBe('{"fromClubId":"club-lsl","toClubId":"club-pbl"}');
  });

  test("case 2: unknown typed value and same club twice are refused", async () => {
    const env = clubEnv("fr");
    env.api.fillClubOptions(CLUBS);
    env.api.initClubMerge();

    env.from.value = "LSL";
    env.to.value = PBL_LABEL;
    const unknown = commandEvent("show-modal");
    await env.dialog.dispatch("command", unknown);
    console.log(`case2 unknown value defaultPrevented=${unknown.defaultPrevented}`);
    expect(unknown.defaultPrevented).toBe(true);
    expect(env.mergeCalls()).toHaveLength(0);

    env.from.value = LSL_LABEL;
    env.to.value = LSL_LABEL;
    const same = commandEvent("show-modal");
    await env.dialog.dispatch("command", same);
    console.log(`case2 same club defaultPrevented=${same.defaultPrevented}`);
    expect(same.defaultPrevented).toBe(true);
    expect(env.mergeCalls()).toHaveLength(0);
  });

  test("case 3: two clubs with the same label resolve to their own ids", async () => {
    const env = clubEnv("fr");
    const clubs = [...CLUBS, { id: "club-pbl-2", code: "PBL", name: "Pointe Bleue" }];
    env.api.fillClubOptions(clubs);
    const values = env.options.children.map((o) => o.value);
    console.log(`case3 options=${JSON.stringify(values)}`);
    expect(values).toContain(`${PBL_LABEL} · club-pbl`);
    expect(values).toContain(`${PBL_LABEL} · club-pbl-2`);
    env.api.initClubMerge();

    env.from.value = `${PBL_LABEL} · club-pbl`;
    env.to.value = LSL_LABEL;
    await env.dialog.dispatch("command", commandEvent("show-modal"));
    await env.confirm.click();
    expect(env.mergeCalls()).toHaveLength(1);
    console.log(`case3 first body=${env.mergeCalls()[0]?.init?.body}`);
    expect(env.mergeCalls()[0]?.init?.body).toBe('{"fromClubId":"club-pbl","toClubId":"club-lsl"}');

    env.api.fillClubOptions(clubs);
    env.from.value = `${PBL_LABEL} · club-pbl-2`;
    env.to.value = LSL_LABEL;
    await env.dialog.dispatch("command", commandEvent("show-modal"));
    await env.confirm.click();
    expect(env.mergeCalls()).toHaveLength(2);
    console.log(`case3 second body=${env.mergeCalls()[1]?.init?.body}`);
    expect(env.mergeCalls()[1]?.init?.body).toBe(
      '{"fromClubId":"club-pbl-2","toClubId":"club-lsl"}',
    );
  });

  test("case 4: English heading uses a plain colon", async () => {
    const env = clubEnv("en");
    env.api.fillClubOptions(CLUBS);
    env.from.value = LSL_LABEL;
    env.to.value = PBL_LABEL;
    env.api.initClubMerge();
    await env.dialog.dispatch("command", commandEvent("show-modal"));
    console.log(`case4 heading=${env.title.textContent}`);
    expect(env.title.textContent).toBe(`Merge clubs: ${LSL_LABEL} → ${PBL_LABEL}`);
  });
});

describe("Club merge undo asks first", () => {
  test("case 10: row opens the dialog naming both clubs; confirm posts the undo", async () => {
    const env = makeEnv("fr");
    const list = env.el("div", "club-merges-list");
    const dialog = env.el("dialog", "club-undo-dialog");
    const title = env.el("h2", "club-undo-title");
    const fromLine = env.el("p", "club-undo-from");
    const toLine = env.el("p", "club-undo-to");
    const confirm = env.el("button", "club-undo-confirm");
    env.api.initClubUndoDialog();
    env.api.renderClubMerges([
      {
        id: 7,
        mergedAt: "2026-12-10T15:04:00.000Z",
        fromCode: "PBL",
        fromName: "Pointe Bleue",
        toClubId: "club-lsl",
        toCode: "LSL",
        toName: "Les Sauteurs du Lac",
        entries: 12,
      },
      {
        id: 5,
        mergedAt: "2026-12-09T10:00:00.000Z",
        fromCode: "NOR",
        fromName: "Nordiques",
        toClubId: "club-lsl",
        toCode: "LSL",
        toName: "Les Sauteurs du Lac",
        entries: 1,
      },
    ]);
    const ul = list.children[0];
    const rows = ul?.children ?? [];
    console.log(
      `case10 rows=${rows.length} row1=${rows[0]?.textContent} row2=${rows[1]?.textContent}`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain(`${PBL_LABEL} fusionné dans ${LSL_LABEL}`);
    expect(rows[0]?.textContent).toContain("12 résultats");
    expect(rows[1]?.textContent).toContain(`Nordiques (NOR) fusionné dans ${LSL_LABEL}`);
    expect(rows[1]?.textContent).toContain("1 résultat");

    const undoBtn = findAll(
      rows[0] as FakeElement,
      (n) => n.tagName === "BUTTON" && n.textContent === ADMIN_TEXT.fr.undo,
    )[0];
    expect(undoBtn).toBeDefined();
    await undoBtn?.click();
    console.log(
      `case10 dialogOpen=${dialog.open} title=${title.textContent} from=${fromLine.textContent} to=${toLine.textContent} undoCalls=${env.undoCalls().length}`,
    );
    expect(dialog.open).toBe(true);
    expect(title.textContent).toBe(`Annuler la fusion\u00A0: ${PBL_LABEL} → ${LSL_LABEL}`);
    expect(fromLine.textContent).toBe(`${ADMIN_TEXT.fr.clubUndoFrom} ${PBL_LABEL}`);
    expect(toLine.textContent).toBe(`${ADMIN_TEXT.fr.clubUndoTo} ${LSL_LABEL}`);
    expect(env.undoCalls()).toHaveLength(0);

    await confirm.click();
    const posts = env.undoCalls().map((c) => `${c.url} ${c.init?.body}`);
    console.log(`case10 after confirm posts=${JSON.stringify(posts)}`);
    expect(posts).toEqual(["/admin/api/club-merges/7/undo {}"]);
  });

  test("case 11: empty list text in English and the undo dialog title", async () => {
    const env = makeEnv("en");
    const list = env.el("div", "club-merges-list");
    const dialog = env.el("dialog", "club-undo-dialog");
    const title = env.el("h2", "club-undo-title");
    env.el("p", "club-undo-from");
    env.el("p", "club-undo-to");
    env.el("button", "club-undo-confirm");
    env.api.initClubUndoDialog();
    env.api.renderClubMerges([]);
    console.log(`case11 empty=${list.textContent}`);
    expect(list.textContent).toBe(ADMIN_TEXT.en.noClubMerges);

    env.api.renderClubMerges([
      {
        id: 3,
        mergedAt: "2026-12-10T15:04:00.000Z",
        fromCode: "PBL",
        fromName: "Pointe Bleue",
        toClubId: "club-lsl",
        toCode: "LSL",
        toName: "Les Sauteurs du Lac",
        entries: 2,
      },
    ]);
    const row = list.children[0]?.children[0];
    const undoBtn = row
      ? findAll(row, (n) => n.tagName === "BUTTON" && n.textContent === ADMIN_TEXT.en.undo)[0]
      : undefined;
    expect(undoBtn).toBeDefined();
    await undoBtn?.click();
    console.log(`case11 dialogOpen=${dialog.open} title=${title.textContent}`);
    expect(dialog.open).toBe(true);
    expect(title.textContent).toBe(`Undo merge: ${PBL_LABEL} → ${LSL_LABEL}`);
  });
});

describe("Retirer asks first", () => {
  test("case 5: published row opens the dialog; Publier posts at once", async () => {
    const env = makeEnv("fr");
    const dialog = env.el("dialog", "meet-unpublish-dialog");
    const title = env.el("h2", "meet-unpublish-title");
    const nameLine = env.el("p", "meet-unpublish-name");
    const confirm = env.el("button", "meet-unpublish-confirm");
    env.api.initMeetUnpublishDialog();

    const row = env.api.buildMeetRow({ ...publishedMeet }, "4–6 déc. 2026");
    const retirer = findAll(
      row,
      (n) => n.tagName === "BUTTON" && n.textContent === ADMIN_TEXT.fr.unpublish,
    )[0];
    expect(retirer).toBeDefined();
    await retirer?.click();
    console.log(
      `case5 dialogOpen=${dialog.open} heading=${title.textContent} name=${nameLine.textContent} publishCalls=${env.publishCalls().length}`,
    );
    expect(dialog.open).toBe(true);
    expect(title.textContent).toBe("Retirer 1 compétition\u202F?");
    expect(nameLine.textContent).toBe(publishedMeet.name);
    expect(env.publishCalls()).toHaveLength(0);

    await confirm.click();
    const posts = env.publishCalls();
    console.log(
      `case5 after confirm posts=${JSON.stringify(posts.map((p) => `${p.url} ${p.init?.body}`))}`,
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toBe(`/admin/api/meets/${MEET_SLUG}/publish`);
    expect(posts[0]?.init?.body).toBe('{"published":false}');

    const draftRow = env.api.buildMeetRow({ ...publishedMeet, published: false }, "4–6 déc. 2026");
    const publier = findAll(
      draftRow,
      (n) => n.tagName === "BUTTON" && n.textContent === ADMIN_TEXT.fr.publish,
    )[0];
    expect(publier).toBeDefined();
    await publier?.click();
    const publishPosts = env.publishCalls();
    console.log(`case5 Publier body=${publishPosts[1]?.init?.body}`);
    expect(publishPosts).toHaveLength(2);
    expect(publishPosts[1]?.init?.body).toBe('{"published":true}');
  });
});

describe("Doublons labelled", () => {
  test("case 6: radios sit in a fieldset legend Plongeur à garder", () => {
    const env = makeEnv("fr");
    const candidate = {
      id: "cand-1",
      score: 0.955,
      doubts: [],
      aliasA: { diverId: "diver-a", name: "ROCHE, NOA", sex: "F", clubs: ["LSL"], ageGroups: [] },
      aliasB: { diverId: "diver-b", name: "ROCHE, NOAH", sex: "F", clubs: ["LSL"], ageGroups: [] },
    };
    const card = env.api.buildCandidateCard(candidate);
    const fieldsets = findAll(card, (n) => n.tagName === "FIELDSET");
    console.log(
      `case6 fieldsets=${fieldsets.length} class=${fieldsets[0]?.className} firstChild=${fieldsets[0]?.children[0]?.tagName}:${fieldsets[0]?.children[0]?.textContent}`,
    );
    expect(fieldsets).toHaveLength(1);
    expect(fieldsets[0]?.className).toBe("candidate-choices");
    const legend = fieldsets[0]?.children[0];
    expect(legend?.tagName).toBe("LEGEND");
    expect(legend?.textContent).toBe("Plongeur à garder");
    const radios = findAll(
      fieldsets[0] as FakeElement,
      (n) => n.tagName === "INPUT" && n.type === "radio",
    );
    console.log(`case6 radios=${JSON.stringify(radios.map((r) => r.name))}`);
    expect(radios.map((r) => r.name)).toEqual(["keep-cand-1", "keep-cand-1"]);
  });
});

describe("Waiting pairs", () => {
  const side = (diverId: string) => ({ diverId, name: "ROCHE, NOA", clubs: [], ageGroups: [] });
  const pair = (id: string) => ({
    id,
    score: 0.71,
    doubts: [],
    aliasA: side("a"),
    aliasB: side("b"),
  });
  const load = async (reply: Record<string, unknown>) => {
    const env = makeEnv("en", reply);
    const section = env.el("section", "held-section");
    const heldCount = env.el("span", "held-count");
    const heldList = env.el("div", "held-list");
    const count = env.el("span", "candidates-count");
    const list = env.el("div", "candidates-list");
    expect(await env.api.loadState()).toBe(true);
    return { section, heldCount, heldList, count, list };
  };

  test("each section counts all its pairs and says how many it shows", async () => {
    const page = await load({
      held: [pair("h1")],
      candidates: [pair("c1")],
      counts: { open: 35528, held: 205 },
    });
    expect(page.section.hidden).toBe(false);
    expect(page.heldCount.textContent).toBe("205");
    expect(page.heldList.children[0]?.textContent).toBe("1 of 205 shown");
    expect(page.heldList.children).toHaveLength(2);
    expect(page.count.textContent).toBe("35,323");
    expect(page.list.children[0]?.textContent).toBe("1 of 35,323 shown");
    expect(page.list.children).toHaveLength(2);
    // A held pair's score is a mark, not a likeness: only the other cards show one.
    const isScore = (n: FakeElement) => n.className === "candidate-score";
    expect(findAll(page.heldList, isScore)).toHaveLength(0);
    expect(findAll(page.list, isScore)).toHaveLength(1);
  });

  test("with no held pair open, their section is hidden", async () => {
    const page = await load({ candidates: [pair("c1")], counts: { open: 1, held: 0 } });
    expect(page.section.hidden).toBe(true);
    expect(page.list.children).toHaveLength(1);
  });

  test("the held pairs come first on the page, then the merges, then the other pairs", async () => {
    const html = await renderAdminPage(
      "en",
      new URL("https://diveten.test/admin/matches"),
      "matches",
      "owner@example.test",
      false,
    ).text();
    const at = ["held-section", "merges-section", "candidates-section"].map((id) =>
      html.indexOf(`id="${id}"`),
    );
    expect(at[0]).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});

describe("Diver merges", () => {
  test("counts the doubtful ones and shows both sides with the reasons", () => {
    const env = makeEnv("en");
    const list = env.el("div", "merges-list");
    const side = (club: string, year: number) => ({
      clubs: [club],
      ageGroups: [{ group: "C - Group", years: [year] }],
    });
    const merge = (id: number, discardedName: string, doubts: string[]) => ({
      id,
      mergedAt: "2026-12-10T15:04:00.000Z",
      keptName: "ROCHE, NOA",
      discardedName,
      doubts,
      discarded: side("Pointe Bleue", 2023),
      kept: side("Nordiques", 2021),
    });
    env.api.renderMerges([
      merge(2, "ROCHE, NINA", ["first_names", "clubs"]),
      merge(1, "ROCHE, NOA", []),
    ]);

    expect(list.children[0]?.textContent).toBe("Merges to check first: 1 of 2.");
    const [doubtful, plain] = list.children[1]?.children ?? [];
    const texts = (root: FakeElement | undefined, className: string) =>
      findAll(root as FakeElement, (n) => n.className.split(" ").includes(className)).map(
        (n) => n.textContent,
      );
    expect(texts(doubtful, "badge")).toEqual([
      ADMIN_TEXT.en.doubtFirstNames,
      ADMIN_TEXT.en.doubtClubs,
    ]);
    expect(texts(plain, "badge")).toEqual([]);
    expect(texts(doubtful, "item-name")).toEqual(["ROCHE, NINA", "ROCHE, NOA"]);
    expect(texts(doubtful, "dup-clubs")).toEqual(["Clubs: Pointe Bleue", "Clubs: Nordiques"]);
    expect(texts(doubtful, "dup-ages")).toEqual([
      "Age groups: C - Group (2023)",
      "Age groups: C - Group (2021)",
    ]);
  });
});

describe("Contrast", () => {
  const rootBlock = adminCss.match(/^:root\s*\{([^}]*)\}/m)?.[1] ?? "";
  const palette: Record<string, string> = {};
  for (const [, name, value] of rootBlock.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    palette[name] = value.trim();
  }
  const luminance = (hex: string): number => {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (match === null) throw new Error(`not a #rrggbb colour: ${hex}`);
    const [r, g, b] = match.slice(1).map((part) => {
      const c = Number.parseInt(part, 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (fg: string, bg: string): number => {
    const a = luminance(palette[fg] as string);
    const b = luminance(palette[bg] as string);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  test("case 7: primary and control border pass contrast, controls use --control-border", () => {
    const onPrimary = ratio("--surface", "--primary");
    console.log(
      `case7 --surface on --primary ${palette["--primary"]} = ${onPrimary.toFixed(2)}:1 (min 4.5:1)`,
    );
    expect(onPrimary).toBeGreaterThanOrEqual(4.5);
    const onHover = ratio("--surface", "--primary-hover");
    console.log(
      `case7 --surface on --primary-hover ${palette["--primary-hover"]} = ${onHover.toFixed(2)}:1 (min 4.5:1)`,
    );
    expect(onHover).toBeGreaterThanOrEqual(4.5);
    const control = ratio("--control-border", "--surface");
    console.log(
      `case7 --control-border ${palette["--control-border"]} on --surface = ${control.toFixed(2)}:1 (min 3:1)`,
    );
    expect(control).toBeGreaterThanOrEqual(3);
    const controlRule =
      adminCss.match(/select,\s*input\[type="search"\][^}]*\{([^}]*)\}/)?.[1] ?? "";
    console.log(
      `case7 control rule declares control-border=${controlRule.includes("border: 1px solid var(--control-border)")}`,
    );
    expect(controlRule).toContain("border: 1px solid var(--control-border)");
    const pasteRule = adminCss.match(/\.bulk-paste textarea\s*\{([^}]*)\}/)?.[1] ?? "";
    console.log(
      `case7 paste rule declares control-border=${pasteRule.includes("border: 1px solid var(--control-border)")}`,
    );
    expect(pasteRule).toContain("border: 1px solid var(--control-border)");
  });
});

describe("Meet row", () => {
  test("case 8: note-only check shows detail button, source line, one-line dates class", async () => {
    const env = makeEnv("fr");
    const dialog = env.el("dialog", "meet-checks-dialog");
    env.el("h2", "meet-checks-title");
    const body = env.el("div", "meet-checks-body");
    const opener = env.el("button", "meet-checks-opener");
    const meet = { ...publishedMeet, venue: "", city: "", checks: { noVenue: 1 } };
    const row = env.api.buildMeetRow({ ...meet }, "4–6 déc. 2026");
    const detailButtons = findAll(
      row,
      (n) => n.tagName === "BUTTON" && n.textContent === ADMIN_TEXT.fr.meetChecksButton,
    );
    const detailDivs = findAll(row, (n) => n.className.split(" ").includes("meet-checks-detail"));
    const cells = row.children;
    const sourceCell = cells.find((c) => c.getAttribute("data-label") === ADMIN_TEXT.fr.colSource);
    const datesCell = cells.find((c) => c.className.split(" ").includes("cell-dates"));
    const meetCell = cells[1];
    const sourceLine = meetCell
      ? findAll(meetCell, (n) => n.className.split(" ").includes("meet-source"))[0]
      : undefined;
    console.log(
      `case8 detailButtons=${detailButtons.length} detailDivs=${detailDivs.length} cells=${cells.length} hasSourceCell=${sourceCell !== undefined} datesClass=${datesCell?.className} sourceLine=${sourceLine?.textContent}`,
    );
    expect(detailButtons).toHaveLength(1);
    expect(detailDivs).toHaveLength(0);
    expect(cells).toHaveLength(9);
    expect(sourceCell).toBeUndefined();
    expect(datesCell?.className).toContain("cell-dates");
    expect(sourceLine?.textContent).toBe(publishedMeet.source);

    await env.api.openMeetChecksDialog({ ...meet }, opener);
    console.log(
      `case8 dialogOpen=${dialog.open} body=${body.textContent} fetchCalls=${env.calls.length}`,
    );
    expect(dialog.open).toBe(true);
    expect(body.textContent).toContain(ADMIN_TEXT.fr.checkNoVenue);
    expect(env.calls).toHaveLength(0);
  });
});

describe("Page markup", () => {
  test("case 9: clubs inputs, datalist, dialog order; meets unpublish dialog order", async () => {
    const clubsHtml = await renderAdminPage(
      "fr",
      new URL("https://diveten.test/admin/clubs"),
      "clubs",
      "owner@example.test",
      false,
    ).text();
    console.log(
      `case9 clubs hasList=${clubsHtml.includes('list="merge-clubs-options"')} hasDatalist=${clubsHtml.includes('<datalist id="merge-clubs-options">')} hasOldSelect=${clubsHtml.includes("from-club-select")}`,
    );
    expect(clubsHtml).toMatch(/id="from-club-input"[^>]*list="merge-clubs-options"/);
    expect(clubsHtml).toMatch(/id="to-club-input"[^>]*list="merge-clubs-options"/);
    expect(clubsHtml).toContain('<datalist id="merge-clubs-options">');
    expect(clubsHtml).not.toContain("from-club-select");
    expect(clubsHtml).toContain('commandfor="merge-clubs-dialog"');
    expect(clubsHtml).toContain('command="show-modal"');
    const mergeDialog = clubsHtml.slice(clubsHtml.indexOf('id="merge-clubs-dialog"'));
    const cancelIdx = mergeDialog.indexOf('id="merge-clubs-cancel"');
    const confirmIdx = mergeDialog.indexOf('id="merge-clubs-confirm"');
    const cancelTag = mergeDialog.slice(cancelIdx, mergeDialog.indexOf(">", cancelIdx));
    console.log(`case9 merge cancelBeforeConfirm=${cancelIdx < confirmIdx} cancelTag=${cancelTag}`);
    expect(cancelIdx).toBeGreaterThanOrEqual(0);
    expect(cancelIdx).toBeLessThan(confirmIdx);
    expect(cancelTag).toContain("autofocus");
    expect(cancelTag).toContain('command="close"');

    const meetsHtml = await renderAdminPage(
      "fr",
      new URL("https://diveten.test/admin"),
      "meets",
      "owner@example.test",
      false,
    ).text();
    const unpublishDialog = meetsHtml.slice(meetsHtml.indexOf('id="meet-unpublish-dialog"'));
    const uCancel = unpublishDialog.indexOf('id="meet-unpublish-cancel"');
    const uYes = unpublishDialog.indexOf(ADMIN_TEXT.fr.meetsYesUnpublish);
    console.log(
      `case9 unpublish cancelBeforeYes=${uCancel < uYes} cancelIdx=${uCancel} yesIdx=${uYes}`,
    );
    expect(uCancel).toBeGreaterThanOrEqual(0);
    expect(uCancel).toBeLessThan(uYes);
  });

  test("case 12: club merges section sits between merge form and rename; undo dialog order", async () => {
    const clubsHtml = await renderAdminPage(
      "fr",
      new URL("https://diveten.test/admin/clubs"),
      "clubs",
      "owner@example.test",
      false,
    ).text();
    const clubsIdx = clubsHtml.indexOf('id="clubs-section"');
    const mergesIdx = clubsHtml.indexOf('id="club-merges-section"');
    const namesIdx = clubsHtml.indexOf('id="club-names-section"');
    console.log(
      `case12 order clubs=${clubsIdx} merges=${mergesIdx} names=${namesIdx} between=${clubsIdx < mergesIdx && mergesIdx < namesIdx}`,
    );
    expect(clubsIdx).toBeGreaterThanOrEqual(0);
    expect(mergesIdx).toBeGreaterThan(clubsIdx);
    expect(mergesIdx).toBeLessThan(namesIdx);

    const dialogHtml = clubsHtml.slice(clubsHtml.indexOf('id="club-undo-dialog"'));
    const cancelIdx = dialogHtml.indexOf('id="club-undo-cancel"');
    const confirmIdx = dialogHtml.indexOf('id="club-undo-confirm"');
    const cancelTag = dialogHtml.slice(cancelIdx, dialogHtml.indexOf(">", cancelIdx));
    const confirmTag = dialogHtml.slice(confirmIdx, dialogHtml.indexOf(">", confirmIdx));
    const confirmEnd = dialogHtml.indexOf("</button>", confirmIdx);
    const confirmText = dialogHtml.slice(dialogHtml.indexOf(">", confirmIdx) + 1, confirmEnd);
    console.log(
      `case12 cancelBeforeConfirm=${cancelIdx < confirmIdx} cancelTag=${cancelTag} confirmText=${confirmText}`,
    );
    expect(cancelIdx).toBeGreaterThanOrEqual(0);
    expect(cancelIdx).toBeLessThan(confirmIdx);
    expect(cancelTag).toContain("autofocus");
    expect(cancelTag).toContain('command="close"');
    expect(confirmText).toBe(ADMIN_TEXT.fr.yesUndo);
    expect(confirmTag).toContain('id="club-undo-confirm"');
  });
});
