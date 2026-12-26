// DiveTen — Admin Client
// Vanilla DOM manipulation without inline HTML or stored tokens.

const T = JSON.parse(document.getElementById("admin-text")?.textContent ?? "{}");

function fmt(template, vars) {
  return String(template ?? "").replace(/\{(\w+)\}/g, (match, key) =>
    key in vars ? String(vars[key]) : match,
  );
}

/** The admin text key for each 409 reason code the Worker sends (worker/admin/index.ts `conflict`). */
const CONFLICT_TEXT_KEYS = {
  candidate_merged: "conflictCandidateMerged",
  candidate_rejected: "conflictCandidateRejected",
  divers_share_entry: "conflictDiversShareEntry",
  undo_later_merge: "conflictUndoLaterMerge",
  undo_kept_gone: "conflictUndoKeptGone",
  club_undo_later_merge: "conflictClubUndoLaterMerge",
  club_undo_rows_changed: "conflictClubUndoRowsChanged",
  changed: "conflictChanged",
  not_saved: "conflictNotSaved",
};

/** A failed admin request; the message is in the page language, the reason when the code is known. */
class HttpError extends Error {
  constructor(status, code = null) {
    const key =
      typeof code === "string" && Object.hasOwn(CONFLICT_TEXT_KEYS, code)
        ? CONFLICT_TEXT_KEYS[code]
        : null;
    super(key ? T[key] : fmt(T.httpError, { status }));
    this.status = status;
    this.code = code;
  }
}

const PAGE_LANG = document.documentElement.lang === "fr" ? "fr" : "en";
const PAGE_LOCALE = PAGE_LANG === "fr" ? "fr-CA" : "en-CA";
const MEET_DATE_FORMATTER = new Intl.DateTimeFormat(PAGE_LOCALE, {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const TEXT_COLLATOR = new Intl.Collator(PAGE_LOCALE);

function parseUtcDate(iso) {
  if (!iso) return null;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatMeetDates(startDate, endDate) {
  if (!startDate && !endDate) return T.noDate;
  const startObj = parseUtcDate(startDate);
  const endObj = parseUtcDate(endDate);
  if (startObj && (!endObj || startDate === endDate)) {
    return MEET_DATE_FORMATTER.format(startObj);
  }
  if (!startObj && endObj) {
    return MEET_DATE_FORMATTER.format(endObj);
  }
  if (startObj && endObj) {
    return MEET_DATE_FORMATTER.formatRange(startObj, endObj);
  }
  return startDate ?? endDate ?? T.noDate;
}

function foldSearchText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

/** The season `YYYY-YYYY` of a meet starting on `startDate` (September opens a season), or "none". */
function meetSeason(startDate) {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(startDate ?? "");
  if (!match) return "none";
  const year = Number(match[1]);
  return Number(match[2]) >= 9 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

/** How many checks a meet fails: each non-zero count of `checks`, plus 1 for parse problems. */
function meetReviewCount(m) {
  let n = m.problems > 0 ? 1 : 0;
  for (const count of Object.values(m.checks ?? {})) if (count > 0) n++;
  return n;
}

/** One localized line per failing check of a meet, parse problems last. */
function meetCheckLines(m) {
  const c = m.checks ?? {};
  const lines = [];
  if (c.emptyEvents > 0) lines.push(countText("checkEmptyEvents", c.emptyEvents));
  if (c.standingsOnlyEvents > 0) lines.push(countText("checkStandingsOnly", c.standingsOnlyEvents));
  if (c.totalMismatch > 0) lines.push(countText("checkTotalMismatch", c.totalMismatch));
  if (c.noClub > 0) lines.push(countText("checkNoClub", c.noClub));
  if (c.noStartDate > 0) lines.push(T.checkNoStartDate);
  if (c.venueIsName > 0) lines.push(T.checkVenueIsName);
  if (c.nameNoComma > 0) lines.push(countText("checkNameNoComma", c.nameNoComma));
  if (c.diverTwoClubs > 0) lines.push(countText("checkDiverTwoClubs", c.diverTwoClubs));
  if (c.clubOnlyHere > 0) lines.push(countText("checkClubOnlyHere", c.clubOnlyHere));
  if (c.openCandidates > 0) lines.push(countText("checkOpenCandidates", c.openCandidates));
  if (c.diverBothSexes > 0) lines.push(countText("checkDiverBothSexes", c.diverBothSexes));
  if (c.diverTwiceInEvent > 0) lines.push(countText("checkDiverTwiceInEvent", c.diverTwiceInEvent));
  if (c.noVenue > 0) lines.push(T.checkNoVenue);
  if (c.twinMeet > 0) lines.push(T.checkTwinMeet);
  if (c.datesFromPrint > 0) lines.push(T.checkDatesFromPrint);
  if (c.eventsNotImported > 0) lines.push(countText("checkEventsNotImported", c.eventsNotImported));
  if (m.problems > 0) lines.push(countText("checkParseProblems", m.problems));
  return lines;
}

/** The checks the detail request lists, in `meetCheckLines` order: [reply key, text key]. */
const MEET_DETAIL_CHECKS = [
  ["emptyEvents", "checkEmptyEvents"],
  ["standingsOnlyEvents", "checkStandingsOnly"],
  ["totalMismatch", "checkTotalMismatch"],
  ["noClub", "checkNoClub"],
  ["nameNoComma", "checkNameNoComma"],
  ["diverTwoClubs", "checkDiverTwoClubs"],
  ["clubOnlyHere", "checkClubOnlyHere"],
  ["openCandidates", "checkOpenCandidates"],
  ["diverBothSexes", "checkDiverBothSexes"],
  ["diverTwiceInEvent", "checkDiverTwiceInEvent"],
  ["twinMeet", "checkTwinMeet"],
  ["eventsNotImported", "checkEventsNotImported"],
  ["problems", "checkParseProblems"],
];

/** The meet-level checks the detail request does not list: [reply key, text key]. */
const MEET_NOTE_CHECKS = [
  ["noStartDate", "checkNoStartDate"],
  ["venueIsName", "checkVenueIsName"],
  ["noVenue", "checkNoVenue"],
  ["datesFromPrint", "checkDatesFromPrint"],
];

/** The localized lines for the note checks a meet fails, in `MEET_NOTE_CHECKS` order. */
function meetCheckNotes(m) {
  return MEET_NOTE_CHECKS.filter(([key]) => (m.checks?.[key] ?? 0) > 0).map(
    ([, textKey]) => T[textKey],
  );
}

/** True when the meet fails a check the detail request lists (parse problems included). */
function meetHasCheckDetails(m) {
  return MEET_DETAIL_CHECKS.some(([key]) =>
    key === "problems" ? m.problems > 0 : (m.checks?.[key] ?? 0) > 0,
  );
}

/** True when the meet passes the checks filter: "" shows all, "clean" no failing check, "review" some. */
function meetPassesChecks(m, checks) {
  if (checks === "clean") return meetReviewCount(m) === 0;
  if (checks === "review") return meetReviewCount(m) > 0;
  return true;
}

/** Each 64-hex string in `text`, lowercased, once, in the order first seen. */
function slugsInText(text) {
  const found =
    String(text ?? "")
      .toLowerCase()
      .match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? [];
  return [...new Set(found)];
}

const TOAST_MAX_VISIBLE = 3;
const TOAST_DURATION_MS = 10000;
const pendingToasts = [];
const activeToasts = [];

function flushToastQueue() {
  const container = document.getElementById("notice-container");
  if (!container) return;
  while (activeToasts.length < TOAST_MAX_VISIBLE && pendingToasts.length > 0) {
    const entry = pendingToasts.shift();
    if (entry) mountToast(container, entry);
  }
}

function mountToast(container, { message, isError }) {
  const toast = document.createElement("div");
  toast.className = isError ? "toast toast-error" : "toast toast-success";
  toast.setAttribute("role", isError ? "alert" : "status");

  const body = document.createElement("div");
  body.className = "toast-body";

  const msgEl = document.createElement("span");
  msgEl.className = "toast-message";
  msgEl.textContent = message;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "notice-close";
  closeBtn.textContent = "✕";
  closeBtn.setAttribute("aria-label", T.close);

  body.appendChild(msgEl);
  body.appendChild(closeBtn);
  toast.appendChild(body);

  if (!isError) {
    const lifeEl = document.createElement("div");
    lifeEl.className = "toast-life";
    lifeEl.setAttribute("aria-hidden", "true");
    toast.appendChild(lifeEl);
  }

  const record = {
    el: toast,
    timerId: null,
    remainingMs: isError ? Number.POSITIVE_INFINITY : TOAST_DURATION_MS,
    startedAt: null,
    hovered: false,
    focused: false,
    dismissed: false,
  };

  const dismiss = () => {
    if (record.dismissed) return;
    record.dismissed = true;
    if (record.timerId !== null) {
      clearTimeout(record.timerId);
      record.timerId = null;
    }
    record.startedAt = null;
    toast.removeEventListener("pointerenter", onPointerEnter);
    toast.removeEventListener("pointerleave", onPointerLeave);
    toast.removeEventListener("focusin", onFocusIn);
    toast.removeEventListener("focusout", onFocusOut);
    closeBtn.removeEventListener("click", dismiss);
    toast.remove();
    const idx = activeToasts.indexOf(record);
    if (idx !== -1) activeToasts.splice(idx, 1);
    flushToastQueue();
  };

  const updatePauseState = () => {
    if (record.dismissed) return;
    const paused = record.hovered || record.focused;
    if (paused) {
      if (record.startedAt !== null) {
        const elapsed = Math.max(0, performance.now() - record.startedAt);
        record.remainingMs = Math.max(0, record.remainingMs - elapsed);
        record.startedAt = null;
      }
      if (record.timerId !== null) {
        clearTimeout(record.timerId);
        record.timerId = null;
      }
      toast.classList.add("is-paused");
      return;
    }

    toast.classList.remove("is-paused");
    if (!isError && record.timerId === null) {
      if (record.remainingMs <= 0) {
        dismiss();
        return;
      }
      record.startedAt = performance.now();
      record.timerId = setTimeout(() => {
        record.timerId = null;
        record.startedAt = null;
        record.remainingMs = 0;
        dismiss();
      }, record.remainingMs);
    }
  };

  const onPointerEnter = (e) => {
    if (e.pointerType === "touch") return;
    record.hovered = true;
    updatePauseState();
  };

  const onPointerLeave = (e) => {
    if (e.pointerType === "touch") return;
    record.hovered = false;
    updatePauseState();
  };

  const onFocusIn = () => {
    record.focused = true;
    updatePauseState();
  };

  const onFocusOut = (e) => {
    if (e.relatedTarget instanceof Node && toast.contains(e.relatedTarget)) {
      return;
    }
    record.focused = false;
    updatePauseState();
  };

  toast.addEventListener("pointerenter", onPointerEnter);
  toast.addEventListener("pointerleave", onPointerLeave);
  toast.addEventListener("focusin", onFocusIn);
  toast.addEventListener("focusout", onFocusOut);
  closeBtn.addEventListener("click", dismiss);

  activeToasts.push(record);
  container.appendChild(toast);
  if (!isError) {
    updatePauseState();
  }
}

function showNotice(message, isError = false) {
  const container = document.getElementById("notice-container");
  if (!container) return;
  pendingToasts.push({ message: String(message), isError: Boolean(isError) });
  flushToastQueue();
}

/** Shows a failed action. A 404 means the row is gone and a 409 that it changed, so the list reloads. */
async function actionFailed(err, reload) {
  showNotice(err instanceof Error ? err.message : String(err), true);
  if (err instanceof HttpError && (err.status === 404 || err.status === 409)) await reload();
}

async function postJson(url, data = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(data),
  });

  if (!res.ok) {
    let code = null;
    if (res.status === 409) {
      try {
        const body = await res.json();
        if (typeof body?.code === "string") code = body.code;
      } catch {
        // A body that is not JSON keeps the generic HTTP error text.
      }
    }
    throw new HttpError(res.status, code);
  }

  return res.json();
}

function showFormError(errorEl, message) {
  errorEl.textContent = String(message);
  errorEl.hidden = false;
}

function clearFormError(errorEl) {
  errorEl.textContent = "";
  errorEl.hidden = true;
}

function setFieldValue(id, value) {
  const field = document.getElementById(id);
  if (field) field.value = value;
}

function fieldValue(id) {
  const field = document.getElementById(id);
  return field ? field.value.trim() : "";
}

let meetEditSlug = null;
let meetEditRecord = null;

function openMeetEditDialog(m) {
  const dialog = document.getElementById("meet-edit-dialog");
  const errorEl = document.getElementById("meet-edit-error");
  if (!dialog || !errorEl) return;
  meetEditSlug = m.slug;
  meetEditRecord = m;
  setFieldValue("meet-edit-name", m.name ?? "");
  setFieldValue("meet-edit-venue", m.venue ?? "");
  setFieldValue("meet-edit-city", m.city ?? "");
  setFieldValue("meet-edit-start", m.startDate ?? "");
  setFieldValue("meet-edit-end", m.endDate ?? "");
  setFieldValue("meet-edit-level", m.level ?? "");
  clearFormError(errorEl);
  dialog.showModal();
}

const MEET_EDIT_FIELDS = ["name", "venue", "city", "startDate", "endDate", "level"];

/** True when the form still holds the meet's stored values: saving would change nothing. */
function meetEditUnchanged(meet, values) {
  return MEET_EDIT_FIELDS.every((key) => String(meet[key] ?? "").trim() === values[key]);
}

function initMeetEditDialog() {
  const dialog = document.getElementById("meet-edit-dialog");
  const form = document.getElementById("meet-edit-form");
  const errorEl = document.getElementById("meet-edit-error");
  const cancelBtn = document.getElementById("meet-edit-cancel");
  const saveBtn = document.getElementById("meet-edit-save");
  if (!dialog || !form || !errorEl || !cancelBtn || !saveBtn) return;

  cancelBtn.addEventListener("click", () => dialog.close());
  // Editing any field hides an earlier error; the next submit checks again.
  form.addEventListener("input", () => clearFormError(errorEl));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const slug = meetEditSlug;
    if (!slug) return;
    const values = {
      name: fieldValue("meet-edit-name"),
      venue: fieldValue("meet-edit-venue"),
      city: fieldValue("meet-edit-city"),
      startDate: fieldValue("meet-edit-start"),
      endDate: fieldValue("meet-edit-end"),
      level: fieldValue("meet-edit-level"),
    };
    if (meetEditRecord && meetEditUnchanged(meetEditRecord, values)) {
      dialog.close();
      return;
    }
    if (!values.name) {
      showFormError(errorEl, T.nameRequired);
      return;
    }
    if ((values.startDate === "") !== (values.endDate === "")) {
      showFormError(errorEl, T.datesBothOrNone);
      return;
    }
    if (values.startDate > values.endDate) {
      showFormError(errorEl, T.datesOrder);
      return;
    }
    saveBtn.disabled = true;
    try {
      await postJson(`/admin/api/meets/${slug}/edit`, values);
      dialog.close();
      showNotice(T.meetEdited);
      await loadMeets();
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        dialog.close();
        await actionFailed(err, loadMeets);
      } else {
        showFormError(errorEl, err instanceof Error ? err.message : String(err));
      }
    } finally {
      saveBtn.disabled = false;
    }
  });
}

let meetChecksSeq = 0;
let meetChecksOpener = null;

function renderMeetChecksBody(body, view, notes = []) {
  body.textContent = "";
  if (notes.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "meet-checks-items meet-checks-notes";
    for (const note of notes) {
      const li = document.createElement("li");
      li.textContent = note;
      ul.appendChild(li);
    }
    body.appendChild(ul);
  }
  if (view.empty) {
    if (notes.length === 0) {
      const p = document.createElement("p");
      p.className = "meet-checks-empty";
      p.textContent = view.empty;
      body.appendChild(p);
    }
    return;
  }
  for (const section of view.sections) {
    const sectionEl = document.createElement("section");
    sectionEl.className = "meet-checks-section";
    const h3 = document.createElement("h3");
    h3.textContent = section.heading;
    sectionEl.appendChild(h3);
    const ul = document.createElement("ul");
    ul.className = "meet-checks-items";
    for (const item of section.items) {
      const li = document.createElement("li");
      if (item.href) {
        const a = document.createElement("a");
        a.href = item.href;
        a.textContent = item.text;
        li.appendChild(a);
      } else {
        const span = document.createElement("span");
        span.textContent = item.text;
        li.appendChild(span);
      }
      if (item.note) {
        const note = document.createElement("span");
        note.className = "meet-checks-note";
        note.textContent = ` · ${item.note}`;
        li.appendChild(note);
      }
      if (item.children.length > 0) {
        const sub = document.createElement("ul");
        for (const child of item.children) {
          const childLi = document.createElement("li");
          const a = document.createElement("a");
          a.href = child.href;
          a.textContent = child.text;
          childLi.appendChild(a);
          sub.appendChild(childLi);
        }
        li.appendChild(sub);
      }
      ul.appendChild(li);
    }
    sectionEl.appendChild(ul);
    body.appendChild(sectionEl);
  }
}

async function openMeetChecksDialog(m, opener) {
  const dialog = document.getElementById("meet-checks-dialog");
  const titleEl = document.getElementById("meet-checks-title");
  const body = document.getElementById("meet-checks-body");
  if (!dialog || !titleEl || !body) return;
  const seq = ++meetChecksSeq;
  meetChecksOpener = opener;
  titleEl.textContent = fmt(T.meetChecksTitle, { meet: m.name });
  const notes = meetCheckNotes(m);
  if (!meetHasCheckDetails(m)) {
    renderMeetChecksBody(body, { sections: [], empty: null }, notes);
    dialog.showModal();
    return;
  }
  body.textContent = T.loading;
  dialog.showModal();
  try {
    const res = await fetch(`/admin/api/meets/${m.slug}/checks`, { credentials: "same-origin" });
    if (seq !== meetChecksSeq) return;
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const reply = await res.json();
    if (seq !== meetChecksSeq) return;
    renderMeetChecksBody(body, meetCheckDetailView(reply), notes);
  } catch (err) {
    if (seq !== meetChecksSeq) return;
    body.textContent = err instanceof Error ? err.message : String(err);
  }
}

function initMeetChecksDialog() {
  const dialog = document.getElementById("meet-checks-dialog");
  const closeBtn = document.getElementById("meet-checks-close");
  if (!dialog || !closeBtn) return;
  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (meetChecksOpener?.isConnected) meetChecksOpener.focus();
    meetChecksOpener = null;
  });
}

let meetUnpublishTarget = null;
let meetUnpublishOpener = null;

function openMeetUnpublishDialog(m, opener) {
  const dialog = document.getElementById("meet-unpublish-dialog");
  const titleEl = document.getElementById("meet-unpublish-title");
  const nameEl = document.getElementById("meet-unpublish-name");
  if (!dialog || !titleEl || !nameEl) return;
  meetUnpublishTarget = m;
  meetUnpublishOpener = opener;
  titleEl.textContent = countText("meetsConfirmUnpublish", 1);
  nameEl.textContent = m.name;
  dialog.showModal();
}

function initMeetUnpublishDialog() {
  const dialog = document.getElementById("meet-unpublish-dialog");
  const confirmBtn = document.getElementById("meet-unpublish-confirm");
  if (!dialog || !confirmBtn) return;
  confirmBtn.addEventListener("click", async () => {
    const m = meetUnpublishTarget;
    if (!m) return;
    confirmBtn.disabled = true;
    try {
      await postJson(`/admin/api/meets/${m.slug}/publish`, { published: false });
      dialog.close();
      showNotice(T.meetUnpublished);
      await loadMeets();
    } catch (err) {
      dialog.close();
      await actionFailed(err, loadMeets);
    } finally {
      confirmBtn.disabled = false;
    }
  });
  dialog.addEventListener("close", () => {
    if (meetUnpublishOpener?.isConnected) meetUnpublishOpener.focus();
    meetUnpublishTarget = null;
    meetUnpublishOpener = null;
  });
}

let renameTarget = null;

function openRenameDialog(target) {
  const dialog = document.getElementById("rename-dialog");
  const titleEl = document.getElementById("rename-dialog-title");
  const input = document.getElementById("rename-input");
  const errorEl = document.getElementById("rename-error");
  if (!dialog || !titleEl || !input || !errorEl) return;
  renameTarget = target;
  titleEl.textContent = target.title;
  input.value = target.current;
  clearFormError(errorEl);
  dialog.showModal();
  input.select();
}

function initRenameDialog() {
  const dialog = document.getElementById("rename-dialog");
  const form = document.getElementById("rename-form");
  const input = document.getElementById("rename-input");
  const errorEl = document.getElementById("rename-error");
  const cancelBtn = document.getElementById("rename-cancel");
  const saveBtn = document.getElementById("rename-save");
  if (!dialog || !form || !input || !errorEl || !cancelBtn || !saveBtn) return;

  cancelBtn.addEventListener("click", () => dialog.close());
  // Editing any field hides an earlier error; the next submit checks again.
  form.addEventListener("input", () => clearFormError(errorEl));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const target = renameTarget;
    if (!target) return;
    const value = input.value.trim();
    if (!value) {
      showFormError(errorEl, T.nameRequired);
      return;
    }
    saveBtn.disabled = true;
    try {
      await postJson(target.url, { [target.bodyKey]: value });
      dialog.close();
      showNotice(fmt(target.successText, { name: value }));
      await target.onDone();
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        dialog.close();
        await actionFailed(err, target.onDone);
      } else {
        showFormError(errorEl, err instanceof Error ? err.message : String(err));
      }
    } finally {
      saveBtn.disabled = false;
    }
  });
}

function renderClubsList(clubs) {
  const listEl = document.getElementById("clubs-list");
  if (!listEl) return;
  listEl.textContent = "";
  if (clubs.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "empty-state";
    emptyMsg.textContent = T.noClubs;
    listEl.appendChild(emptyMsg);
    return;
  }
  const list = document.createElement("ul");
  list.className = "item-list";
  for (const club of clubs) {
    const item = document.createElement("li");
    item.className = "item-row";
    item.setAttribute("data-club-id", club.id);

    const text = document.createElement("div");
    text.className = "item-text";
    const nameEl = document.createElement("div");
    nameEl.className = "item-name";
    nameEl.textContent = club.name;
    const codeEl = document.createElement("div");
    codeEl.className = "item-meta";
    codeEl.textContent = club.code;
    text.appendChild(nameEl);
    text.appendChild(codeEl);

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "btn btn-secondary btn-sm";
    renameBtn.textContent = T.rename;
    renameBtn.addEventListener("click", () => {
      openRenameDialog({
        title: T.renameClubTitle,
        current: club.name,
        url: `/admin/api/clubs/${club.id}/rename`,
        bodyKey: "name",
        successText: T.clubRenamed,
        onDone: () => loadState(),
      });
    });

    item.appendChild(text);
    item.appendChild(renameBtn);
    list.appendChild(item);
  }
  listEl.appendChild(list);
}

const MERGE_TIME_FORMATTER = new Intl.DateTimeFormat(PAGE_LOCALE, {
  dateStyle: "medium",
  timeStyle: "short",
});

function renderMerges(merges) {
  const listEl = document.getElementById("merges-list");
  if (!listEl) return;
  listEl.textContent = "";
  if (merges.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "empty-state";
    emptyMsg.textContent = T.noMerges;
    listEl.appendChild(emptyMsg);
    return;
  }
  const list = document.createElement("ul");
  list.className = "item-list";
  for (const merge of merges) {
    const item = document.createElement("li");
    item.className = "item-row";
    item.setAttribute("data-merge-id", String(merge.id));

    const text = document.createElement("div");
    text.className = "item-text";
    const line = document.createElement("div");
    line.className = "item-name";
    line.textContent = fmt(T.mergeLine, {
      discarded: merge.discardedName,
      kept: merge.keptName ?? T.diverGone,
    });
    const when = document.createElement("div");
    when.className = "item-meta";
    const mergedAt = new Date(merge.mergedAt);
    when.textContent = Number.isNaN(mergedAt.getTime())
      ? String(merge.mergedAt)
      : MERGE_TIME_FORMATTER.format(mergedAt);
    text.appendChild(line);
    text.appendChild(when);

    const actions = document.createElement("div");
    actions.className = "row-actions";
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "btn btn-secondary btn-sm";
    undoBtn.textContent = T.undo;
    undoBtn.addEventListener("click", () => {
      undoBtn.remove();

      const confirmSpan = document.createElement("span");
      confirmSpan.className = "confirm-group";

      const promptText = document.createElement("span");
      promptText.textContent = `${T.confirm} `;

      const yesBtn = document.createElement("button");
      yesBtn.type = "button";
      yesBtn.className = "btn btn-danger btn-sm";
      yesBtn.textContent = T.yesUndo;
      yesBtn.addEventListener("click", async () => {
        yesBtn.disabled = true;
        try {
          await postJson(`/admin/api/merges/${merge.id}/undo`, {});
          showNotice(T.mergeUndone);
          await loadState();
        } catch (err) {
          yesBtn.disabled = false;
          await actionFailed(err, loadState);
        }
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn btn-secondary btn-sm";
      cancelBtn.textContent = T.cancel;
      cancelBtn.addEventListener("click", () => {
        confirmSpan.remove();
        actions.appendChild(undoBtn);
      });

      confirmSpan.appendChild(promptText);
      confirmSpan.appendChild(yesBtn);
      confirmSpan.appendChild(cancelBtn);
      actions.appendChild(confirmSpan);
    });
    actions.appendChild(undoBtn);

    item.appendChild(text);
    item.appendChild(actions);
    list.appendChild(item);
  }
  listEl.appendChild(list);
}

/** "Pointe Bleue (PBL)": a club as the merge form's list names it. */
function clubMergeLabel(name, code) {
  return `${name} (${code})`;
}

function renderClubMerges(clubMerges) {
  const listEl = document.getElementById("club-merges-list");
  if (!listEl) return;
  listEl.textContent = "";
  if (clubMerges.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "empty-state";
    emptyMsg.textContent = T.noClubMerges;
    listEl.appendChild(emptyMsg);
    return;
  }
  const list = document.createElement("ul");
  list.className = "item-list";
  for (const merge of clubMerges) {
    const fromLabel = clubMergeLabel(merge.fromName, merge.fromCode);
    const toLabel = clubMergeLabel(merge.toName, merge.toCode);
    const item = document.createElement("li");
    item.className = "item-row";
    item.setAttribute("data-club-merge-id", String(merge.id));

    const text = document.createElement("div");
    text.className = "item-text";
    const line = document.createElement("div");
    line.className = "item-name";
    line.textContent = fmt(T.clubMergeLine, { from: fromLabel, to: toLabel });
    const meta = document.createElement("div");
    meta.className = "item-meta";
    const mergedAt = new Date(merge.mergedAt);
    const when = Number.isNaN(mergedAt.getTime())
      ? String(merge.mergedAt)
      : MERGE_TIME_FORMATTER.format(mergedAt);
    meta.textContent = `${when} · ${countText("clubMergeResults", merge.entries)}`;
    text.appendChild(line);
    text.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "row-actions";
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "btn btn-secondary btn-sm";
    undoBtn.textContent = T.undo;
    undoBtn.addEventListener("click", () =>
      openClubUndoDialog({ id: merge.id, fromLabel, toLabel }, undoBtn),
    );
    actions.appendChild(undoBtn);

    item.appendChild(text);
    item.appendChild(actions);
    list.appendChild(item);
  }
  listEl.appendChild(list);
}

let clubUndoTarget = null;
let clubUndoOpener = null;

function openClubUndoDialog(target, opener) {
  const dialog = document.getElementById("club-undo-dialog");
  const titleEl = document.getElementById("club-undo-title");
  const fromEl = document.getElementById("club-undo-from");
  const toEl = document.getElementById("club-undo-to");
  if (!dialog || !titleEl || !fromEl || !toEl) return;
  clubUndoTarget = target;
  clubUndoOpener = opener;
  titleEl.textContent = `${T.undo}${PAGE_LANG === "fr" ? "\u00A0: " : ": "}${target.fromLabel} → ${target.toLabel}`;
  fromEl.textContent = `${T.clubUndoFrom} ${target.fromLabel}`;
  toEl.textContent = `${T.clubUndoTo} ${target.toLabel}`;
  dialog.showModal();
}

function initClubUndoDialog() {
  const dialog = document.getElementById("club-undo-dialog");
  const confirmBtn = document.getElementById("club-undo-confirm");
  if (!dialog || !confirmBtn) return;
  confirmBtn.addEventListener("click", async () => {
    const target = clubUndoTarget;
    if (!target) return;
    confirmBtn.disabled = true;
    try {
      await postJson(`/admin/api/club-merges/${target.id}/undo`, {});
      dialog.close();
      showNotice(T.clubMergeUndone);
      await loadState();
    } catch (err) {
      dialog.close();
      await actionFailed(err, loadState);
    } finally {
      confirmBtn.disabled = false;
    }
  });
  dialog.addEventListener("close", () => {
    if (clubUndoOpener?.isConnected) clubUndoOpener.focus();
    clubUndoTarget = null;
    clubUndoOpener = null;
  });
}

const NUMBER_FORMATTER = new Intl.NumberFormat(PAGE_LOCALE);
const TOTAL_FORMATTER = new Intl.NumberFormat(PAGE_LOCALE, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const PERCENT_FORMATTER = new Intl.NumberFormat(PAGE_LOCALE, {
  style: "percent",
  maximumFractionDigits: 1,
});

/** "Score de similarité : 95,5 %" from a 0-1 score. */
function similarityText(score) {
  return fmt(T.similarity, { score: PERCENT_FORMATTER.format(score) });
}

/** One alias of a candidate: name, sex and clubs. */
function aliasLabel(alias) {
  return fmt(T.aliasLine, {
    name: alias.name,
    sex: alias.sex,
    clubs: alias.clubs.join(", ") || T.none,
  });
}

/** Adds "Latest meet: <name>, <dates>" under a candidate side when the diver has a meet. */
function appendLatestMeet(labelEl, alias) {
  if (!alias.latestMeet) return;
  const line = document.createElement("span");
  line.className = "choice-meet";
  line.textContent = fmt(T.latestMeetLine, {
    meet: alias.latestMeet.name,
    dates: formatMeetDates(alias.latestMeet.startDate, alias.latestMeet.endDate),
  });
  labelEl.append(document.createElement("br"), line);
}
const CLOCK_FORMATTER = new Intl.DateTimeFormat(PAGE_LOCALE, { timeStyle: "short" });
const STATUS_DAY_FORMATTER = new Intl.DateTimeFormat(PAGE_LOCALE, {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const STATUS_RUN_COLUMNS = [
  "colDay",
  "colTimes",
  "colPasses",
  "colBooklets",
  "colCalendar",
  "colErrors",
  "colRows",
];

function formatInstant(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : MERGE_TIME_FORMATTER.format(date);
}

function formatClock(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : CLOCK_FORMATTER.format(date);
}

/**
 * The `<key>Single` or `<key>Plural` text for `n`, with `{count}` set to `n`: French takes the
 * singular for 0 and 1, English for 1 only.
 */
function countText(key, n, vars = {}) {
  const singular = PAGE_LANG === "fr" ? n <= 1 : n === 1;
  return fmt(T[`${key}${singular ? "Single" : "Plural"}`], {
    ...vars,
    count: NUMBER_FORMATTER.format(n),
  });
}

/** The diver link of a check detail: the Plongeurs page filtered to the diver's id. */
function meetCheckDiverLink(d) {
  return { text: d.name, href: `/admin/divers?q=${encodeURIComponent(d.id)}` };
}

/** The club link of a check detail: the Clubs page, scrolled to the club. */
function meetCheckClubLink(c) {
  return { text: `${c.name} (${c.code})`, href: `/admin/clubs?club=${encodeURIComponent(c.id)}` };
}

/** "Event · Rank 1 · NAME / NAME · last" for a result of a check detail. */
function meetCheckResultText(item, last) {
  return [
    item.event,
    item.rank == null ? null : fmt(T.meetChecksRank, { rank: item.rank }),
    item.names.join(" / "),
    last,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One item of a check detail list: `{ text, href, note, children }`. */
function meetCheckDetailItem(key, item) {
  const base = { text: "", href: null, note: null, children: [] };
  switch (key) {
    case "emptyEvents":
    case "standingsOnlyEvents":
    case "eventsNotImported":
      return { ...base, text: item.title };
    case "totalMismatch":
      return {
        ...base,
        text: meetCheckResultText(
          item,
          fmt(T.meetChecksTotals, {
            printed: TOTAL_FORMATTER.format(item.printedTotal),
            dives: TOTAL_FORMATTER.format(item.diveTotal),
          }),
        ),
      };
    case "noClub":
      return {
        ...base,
        text: meetCheckResultText(
          item,
          fmt(T.meetChecksPrintedClub, { club: item.printedClub ?? T.none }),
        ),
      };
    case "nameNoComma":
      return {
        ...base,
        ...meetCheckDiverLink(item),
        note: countText("meetChecksResults", item.results),
      };
    case "diverTwoClubs":
      return { ...base, ...meetCheckDiverLink(item), children: item.clubs.map(meetCheckClubLink) };
    case "clubOnlyHere":
      return { ...base, ...meetCheckClubLink(item) };
    case "openCandidates":
      return {
        ...base,
        text: `${item.nameA} / ${item.nameB}`,
        href: `/admin/matches?candidate=${encodeURIComponent(item.id)}`,
      };
    case "diverBothSexes":
      return { ...base, ...meetCheckDiverLink(item) };
    case "diverTwiceInEvent":
      return { ...base, text: item.title, children: item.divers.map(meetCheckDiverLink) };
    case "twinMeet":
      return {
        ...base,
        text: item.name,
        href: `/admin?q=${encodeURIComponent(item.name)}&season=${meetSeason(item.startDate)}`,
        note: item.published ? T.published : T.unpublished,
      };
    case "problems":
      return {
        ...base,
        text:
          item.line == null
            ? item.reason
            : fmt(T.meetChecksProblemLine, { line: item.line, reason: item.reason }),
      };
    default:
      return base;
  }
}

/** The check detail dialog's content: `{ title, sections, empty }`, one section per non-empty list. */
function meetCheckDetailView(reply) {
  const sections = [];
  for (const [key, textKey] of MEET_DETAIL_CHECKS) {
    const list = reply?.checks?.[key];
    if (!Array.isArray(list) || list.length === 0) continue;
    let heading;
    if (key === "twinMeet") heading = T.checkTwinMeet;
    else if (key === "nameNoComma") {
      heading = countText(
        textKey,
        list.reduce((sum, item) => sum + item.results, 0),
      );
    } else heading = countText(textKey, list.length);
    sections.push({ key, heading, items: list.map((item) => meetCheckDetailItem(key, item)) });
  }
  return {
    title: fmt(T.meetChecksTitle, { meet: reply?.name ?? "" }),
    sections,
    empty: sections.length === 0 ? T.meetChecksNothing : null,
  };
}

function calendarOutcomeLabel(outcome) {
  if (outcome === "replaced") return T.calendarReplaced;
  if (outcome === "unchanged") return T.calendarUnchanged;
  if (outcome === "failed") return T.calendarFailed;
  return "—";
}

function appendParagraph(parent, className, text) {
  const p = document.createElement("p");
  if (className) p.className = className;
  p.textContent = text;
  parent.appendChild(p);
  return p;
}

function appendFact(list, label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  list.append(dt, dd);
}

function renderStatusBudget(budget) {
  const el = document.getElementById("status-budget");
  if (!el) return;
  el.textContent = "";
  appendParagraph(
    el,
    "status-figure",
    countText("statusBudgetLine", budget.rowsWritten, {
      ceiling: NUMBER_FORMATTER.format(budget.dailyLimit),
      date: budget.utcDate,
    }),
  );
  const meter = document.createElement("meter");
  meter.className = "status-meter";
  meter.min = 0;
  meter.max = budget.dailyLimit;
  meter.high = Math.round(budget.dailyLimit * 0.8);
  meter.optimum = 0;
  meter.value = Math.min(budget.rowsWritten, budget.dailyLimit);
  meter.setAttribute("aria-label", T.statusBudgetTitle);
  el.appendChild(meter);
}

function renderStatusCalendar(calendar) {
  const el = document.getElementById("status-calendar");
  if (!el) return;
  el.textContent = "";
  if (calendar.season === null) appendParagraph(el, "empty-state", T.statusNoCalendar);
  const list = document.createElement("dl");
  list.className = "status-facts";
  if (calendar.season !== null) {
    appendFact(list, T.statusSeason, calendar.season);
    appendFact(list, T.statusEntries, NUMBER_FORMATTER.format(calendar.entries));
    appendFact(list, T.statusChangedAt, formatInstant(calendar.changedAt));
  }
  appendFact(
    list,
    T.statusCheckedAt,
    calendar.checkedAt
      ? `${formatInstant(calendar.checkedAt)} · ${calendarOutcomeLabel(calendar.checkedOutcome)}`
      : T.statusNever,
  );
  if (calendar.lastFailureAt) {
    appendFact(
      list,
      T.statusLastFailure,
      `${formatInstant(calendar.lastFailureAt)} · HTTP ${calendar.lastFailureStatus}`,
    );
  }
  el.appendChild(list);
}

function statusCell(tr, label, text) {
  const td = document.createElement("td");
  td.setAttribute("data-label", label);
  td.textContent = text;
  tr.appendChild(td);
  return td;
}

function renderStatusRuns(days) {
  const el = document.getElementById("status-runs");
  if (!el) return;
  el.textContent = "";
  const table = document.createElement("table");
  table.className = "status-table";
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const key of STATUS_RUN_COLUMNS) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = T[key];
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  for (const day of days) {
    const tr = document.createElement("tr");
    tr.setAttribute("data-day", day.date);
    const dayCell = statusCell(
      tr,
      T.colDay,
      STATUS_DAY_FORMATTER.format(new Date(`${day.date}T00:00:00Z`)),
    );
    dayCell.className = "cell-primary";
    if (!day.recorded || day.requests === 0) {
      tr.className = "status-day-empty";
      const note = statusCell(
        tr,
        T.colTimes,
        day.recorded ? T.statusNoRequest : T.statusNotRecorded,
      );
      note.className = "cell-note";
      note.colSpan = STATUS_RUN_COLUMNS.length - 1;
    } else {
      statusCell(tr, T.colTimes, `${formatClock(day.firstAt)}–${formatClock(day.lastAt)}`);
      statusCell(tr, T.colPasses, NUMBER_FORMATTER.format(day.passes));
      statusCell(
        tr,
        T.colBooklets,
        [
          countText("statusInserted", day.booklets.inserted),
          countText("statusReread", day.booklets.reread),
          countText("statusLinked", day.booklets.linked),
          countText("statusSkipped", day.booklets.skipped),
          countText("statusUploads", day.rawUploads),
        ].join(" · "),
      );
      statusCell(tr, T.colCalendar, calendarOutcomeLabel(day.calendar));
      statusCell(tr, T.colErrors, NUMBER_FORMATTER.format(day.errors));
      statusCell(tr, T.colRows, NUMBER_FORMATTER.format(day.rowsWritten));
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  el.appendChild(table);
}

function renderStatusProblems(booklets) {
  const el = document.getElementById("status-problems");
  if (!el) return;
  el.textContent = "";
  appendParagraph(
    el,
    "item-meta",
    countText("statusProblemsSummary", booklets.withProblems, {
      files: NUMBER_FORMATTER.format(booklets.files),
    }),
  );
  if (booklets.list.length === 0) {
    appendParagraph(el, "empty-state", T.statusNoProblems);
    return;
  }
  for (const booklet of booklets.list) {
    const details = document.createElement("details");
    details.className = "status-booklet";
    details.setAttribute("data-sha256", booklet.sha256);
    const summary = document.createElement("summary");
    const name = document.createElement("span");
    name.className = "item-name";
    name.textContent = booklet.meetName ?? T.statusUnlinked;
    const count = document.createElement("span");
    count.className = "badge badge-unpublished";
    count.textContent = countText("statusProblemCount", booklet.problems);
    summary.append(name, " ", count);
    details.appendChild(summary);

    appendParagraph(
      details,
      "item-meta",
      fmt(T.statusParser, {
        version: booklet.parserVersion,
        date: formatInstant(booklet.fetchedAt),
        sha: booklet.sha256.slice(0, 12),
      }),
    );
    if (/^https?:\/\//.test(booklet.url)) {
      const link = document.createElement("a");
      link.className = "status-original";
      link.href = booklet.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = T.statusOriginal;
      details.appendChild(link);
    }
    const list = document.createElement("ul");
    list.className = "item-list";
    for (const kind of booklet.kinds) {
      const item = document.createElement("li");
      item.className = "item-row";
      const text = document.createElement("div");
      text.className = "item-text";
      const reason = document.createElement("div");
      reason.className = "item-name";
      reason.lang = "en";
      reason.textContent = kind.kind;
      const lines = document.createElement("div");
      lines.className = "item-meta";
      const parts = [countText("statusKindTimes", kind.count)];
      if (kind.lines.length > 0) {
        parts.push(
          countText("statusKindLines", kind.lines.length, { lines: kind.lines.join(", ") }),
        );
      }
      lines.textContent = parts.join(" · ");
      text.append(reason, lines);
      item.appendChild(text);
      list.appendChild(item);
    }
    details.appendChild(list);
    el.appendChild(details);
  }
}

function renderStatusHidden(list) {
  const el = document.getElementById("status-hidden");
  if (!el) return;
  el.textContent = "";
  if (list.length === 0) {
    appendParagraph(el, "empty-state", T.statusHiddenNone);
    return;
  }
  const ul = document.createElement("ul");
  ul.className = "item-list";
  for (const d of list) {
    const item = document.createElement("li");
    item.className = "item-row";
    const text = document.createElement("div");
    text.className = "item-text";
    const name = document.createElement("div");
    name.className = "item-name";
    const link = document.createElement("a");
    link.href = `/admin/divers?q=${encodeURIComponent(d.id)}`;
    link.textContent = d.displayName;
    name.appendChild(link);
    text.appendChild(name);
    if (d.meets.length > 0) {
      const meta = document.createElement("div");
      meta.className = "item-meta";
      meta.textContent = d.meets.map((m) => m.name).join(", ");
      text.appendChild(meta);
    }
    const actions = document.createElement("div");
    actions.className = "row-actions";
    for (const [label, route, notice] of [
      [T.keepHidden, "hide", T.diverHidden],
      [T.unhide, "unhide", T.diverUnhidden],
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-secondary btn-sm";
      btn.textContent = label;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await postJson(`/admin/api/divers/${d.id}/${route}`, {});
          showNotice(fmt(notice, { name: d.displayName }));
          await loadStatus();
        } catch (err) {
          btn.disabled = false;
          await actionFailed(err, loadStatus);
        }
      });
      actions.appendChild(btn);
    }
    item.append(text, actions);
    ul.appendChild(item);
  }
  el.appendChild(ul);
}

async function loadStatus() {
  try {
    const res = await fetch("/admin/api/status", { credentials: "same-origin" });
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const status = await res.json();
    renderStatusBudget(status.budget);
    renderStatusCalendar(status.calendar);
    renderStatusRuns(status.days);
    renderStatusProblems(status.booklets);
    renderStatusHidden(status.hiddenByReread);
  } catch (err) {
    for (const id of [
      "status-budget",
      "status-calendar",
      "status-runs",
      "status-problems",
      "status-hidden",
    ]) {
      const el = document.getElementById(id);
      if (el) el.textContent = "";
    }
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

function buildCandidateCard(c) {
  const card = document.createElement("div");
  card.className = "candidate-card";
  card.setAttribute("data-candidate-id", c.id);

  const header = document.createElement("div");
  header.className = "candidate-header";
  const scoreSpan = document.createElement("span");
  scoreSpan.className = "candidate-score";
  scoreSpan.textContent = similarityText(c.score);
  header.appendChild(scoreSpan);
  card.appendChild(header);

  const form = document.createElement("fieldset");
  form.className = "candidate-choices";
  const legend = document.createElement("legend");
  legend.textContent = T.diverMergeKeepLabel;
  form.appendChild(legend);

  const optA = document.createElement("label");
  optA.className = "choice-option";
  const radioA = document.createElement("input");
  radioA.type = "radio";
  radioA.name = `keep-${c.id}`;
  radioA.value = c.aliasA.diverId;
  radioA.checked = true;
  const labelA = document.createElement("span");
  labelA.className = "choice-label";
  labelA.textContent = aliasLabel(c.aliasA);
  appendLatestMeet(labelA, c.aliasA);
  optA.appendChild(radioA);
  optA.appendChild(labelA);

  const optB = document.createElement("label");
  optB.className = "choice-option";
  const radioB = document.createElement("input");
  radioB.type = "radio";
  radioB.name = `keep-${c.id}`;
  radioB.value = c.aliasB.diverId;
  const labelB = document.createElement("span");
  labelB.className = "choice-label";
  labelB.textContent = aliasLabel(c.aliasB);
  appendLatestMeet(labelB, c.aliasB);
  optB.appendChild(radioB);
  optB.appendChild(labelB);

  form.appendChild(optA);
  form.appendChild(optB);
  card.appendChild(form);

  const actions = document.createElement("div");
  actions.className = "candidate-actions";

  const mergeBtn = document.createElement("button");
  mergeBtn.type = "button";
  mergeBtn.className = "btn btn-primary";
  mergeBtn.textContent = T.merge;
  mergeBtn.addEventListener("click", async () => {
    mergeBtn.disabled = true;
    rejectBtn.disabled = true;
    try {
      const keepDiverId = radioA.checked ? c.aliasA.diverId : c.aliasB.diverId;
      await postJson(`/admin/api/candidates/${c.id}/merge`, { keepDiverId });
      showNotice(T.merged);
      await loadState();
    } catch (err) {
      mergeBtn.disabled = false;
      rejectBtn.disabled = false;
      await actionFailed(err, loadState);
    }
  });

  const rejectBtn = document.createElement("button");
  rejectBtn.type = "button";
  rejectBtn.className = "btn btn-secondary";
  rejectBtn.textContent = T.reject;
  rejectBtn.addEventListener("click", async () => {
    mergeBtn.disabled = true;
    rejectBtn.disabled = true;
    try {
      await postJson(`/admin/api/candidates/${c.id}/reject`, {});
      showNotice(T.rejected);
      await loadState();
    } catch (err) {
      mergeBtn.disabled = false;
      rejectBtn.disabled = false;
      await actionFailed(err, loadState);
    }
  });

  actions.appendChild(mergeBtn);
  actions.appendChild(rejectBtn);
  card.appendChild(actions);

  return card;
}

async function loadState() {
  const countEl = document.getElementById("candidates-count");
  const listEl = document.getElementById("candidates-list");

  try {
    const res = await fetch("/admin/api/state", { credentials: "same-origin" });
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const state = await res.json();

    // 1. Render candidates
    if (countEl) countEl.textContent = String(state.candidates.length);
    if (listEl) {
      listEl.textContent = "";
      if (state.candidates.length === 0) {
        const emptyMsg = document.createElement("p");
        emptyMsg.className = "empty-state";
        emptyMsg.textContent = T.noCandidates;
        listEl.appendChild(emptyMsg);
      } else {
        for (const c of state.candidates) {
          listEl.appendChild(buildCandidateCard(c));
        }
      }
    }

    // 2. Render club options
    fillClubOptions(Array.isArray(state.clubs) ? state.clubs : []);

    // 3. Clubs to rename and recent diver and club merges to undo
    renderClubsList(Array.isArray(state.clubs) ? state.clubs : []);
    renderMerges(Array.isArray(state.merges) ? state.merges : []);
    renderClubMerges(Array.isArray(state.clubMerges) ? state.clubMerges : []);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
    return false;
  }
  return true;
}

let clubsByLabel = new Map();
let pendingClubMerge = null;

function clubOptionLabels(clubs) {
  const counts = new Map();
  for (const club of clubs) {
    const base = `${club.name} (${club.code})`;
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return clubs.map((club) => {
    const base = `${club.name} (${club.code})`;
    return [counts.get(base) > 1 ? `${base} · ${club.id}` : base, club];
  });
}

function fillClubOptions(clubs) {
  const list = document.getElementById("merge-clubs-options");
  if (!list) return;
  list.textContent = "";
  clubsByLabel = new Map();
  for (const [label, club] of clubOptionLabels(clubs)) {
    clubsByLabel.set(label, club);
    const option = document.createElement("option");
    option.value = label;
    list.appendChild(option);
  }
}

function prepareClubMerge() {
  const fromLabel = fieldValue("from-club-input");
  const toLabel = fieldValue("to-club-input");
  const from = clubsByLabel.get(fromLabel);
  const to = clubsByLabel.get(toLabel);
  if (!from || !to) {
    showNotice(T.pickTwo, true);
    return false;
  }
  if (from.id === to.id) {
    showNotice(T.sameClub, true);
    return false;
  }
  pendingClubMerge = { fromClubId: from.id, toClubId: to.id };
  const titleEl = document.getElementById("merge-clubs-title");
  const fromEl = document.getElementById("merge-clubs-from");
  const toEl = document.getElementById("merge-clubs-to");
  if (titleEl) {
    titleEl.textContent = `${T.mergeClubs}${PAGE_LANG === "fr" ? "\u00A0: " : ": "}${fromLabel} → ${toLabel}`;
  }
  if (fromEl) fromEl.textContent = `${T.fromClub} ${fromLabel}`;
  if (toEl) toEl.textContent = `${T.toClub} ${toLabel}`;
  return true;
}

async function confirmClubMerge() {
  const merge = pendingClubMerge;
  if (!merge) return;
  const dialog = document.getElementById("merge-clubs-dialog");
  const confirmBtn = document.getElementById("merge-clubs-confirm");
  if (confirmBtn) confirmBtn.disabled = true;
  try {
    await postJson("/admin/api/clubs/merge", merge);
    dialog?.close();
    showNotice(T.clubsMerged);
    setFieldValue("from-club-input", "");
    setFieldValue("to-club-input", "");
    await loadState();
  } catch (err) {
    dialog?.close();
    await actionFailed(err, loadState);
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

function initClubMerge() {
  const dialog = document.getElementById("merge-clubs-dialog");
  const confirmBtn = document.getElementById("merge-clubs-confirm");
  if (!dialog || !confirmBtn) return;
  dialog.addEventListener("command", (e) => {
    if (e.command === "show-modal" && !prepareClubMerge()) e.preventDefault();
  });
  dialog.addEventListener("close", () => {
    pendingClubMerge = null;
  });
  confirmBtn.addEventListener("click", confirmClubMerge);
}

/** On Clubs (`?club=<id>`) and Doublons (`?candidate=<id>`): scrolls to and marks the row a Meets check links to, or says it is gone. */
function markLinkedItem() {
  const params = new URL(location.href).searchParams;
  const clubId = params.get("club");
  const candidateId = params.get("candidate");
  if (clubId !== null && document.getElementById("clubs-list")) {
    markItem("#clubs-list li.item-row", "clubId", clubId, T.meetChecksClubGone);
  }
  if (candidateId !== null && document.getElementById("candidates-list")) {
    markItem(
      "#candidates-list .candidate-card",
      "candidateId",
      candidateId,
      T.meetChecksCandidateGone,
    );
  }
}

function markItem(selector, dataKey, id, goneText) {
  const el = [...document.querySelectorAll(selector)].find((node) => node.dataset[dataKey] === id);
  if (!el) {
    showNotice(goneText, true);
    return;
  }
  el.setAttribute("aria-current", "true");
  el.scrollIntoView({ block: "center" });
}

function updateLangSwitchLinks() {
  const current = new URL(location.href);
  const links = document.querySelectorAll(".lang-switch a[href], .rail-lang-btn[href]");
  for (const link of links) {
    const rawHref = link.getAttribute("href");
    if (!rawHref) continue;
    const parsed = new URL(rawHref, location.href);
    const targetLang = parsed.searchParams.get("lang");
    const next = new URL(current.href);
    if (targetLang === "fr" || targetLang === "en") {
      next.searchParams.set("lang", targetLang);
    }
    link.setAttribute("href", `${next.pathname}${next.search}`);
  }
}

function readTableStateFromUrl(defaults, columns) {
  const url = new URL(location.href);
  const q = url.searchParams.get("q") ?? "";
  const rawSort = url.searchParams.get("sort");
  const rawDir = url.searchParams.get("dir");
  const validCol = columns.find((c) => c.sortable && c.key === rawSort);
  const validDir = rawDir === "asc" || rawDir === "desc" ? rawDir : null;
  if (validCol && validDir) {
    return { q, sort: validCol.key, dir: validDir, explicitSort: true };
  }
  if (validCol && rawDir === null) {
    return { q, sort: validCol.key, dir: defaults.dir, explicitSort: true };
  }
  return { q, sort: defaults.sort, dir: defaults.dir, explicitSort: false };
}

function syncTableUrl(state) {
  const url = new URL(location.href);
  const trimmed = state.q.trim();
  if (trimmed) {
    url.searchParams.set("q", trimmed);
  } else {
    url.searchParams.delete("q");
  }
  if (state.explicitSort) {
    url.searchParams.set("sort", state.sort);
    url.searchParams.set("dir", state.dir);
  } else {
    url.searchParams.delete("sort");
    url.searchParams.delete("dir");
  }
  for (const key of ["status", "season", "checks"]) {
    if (!(key in state)) continue;
    if (state[key]) url.searchParams.set(key, state[key]);
    else url.searchParams.delete(key);
  }
  history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  updateLangSwitchLinks();
}

function sortRows(rows, columns, sortKey, dir) {
  const col = columns.find((c) => c.sortable && c.key === sortKey);
  if (!col) return rows.slice();
  const factor = dir === "desc" ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (col.isMissing) {
        const aMissing = col.isMissing(a.row);
        const bMissing = col.isMissing(b.row);
        if (aMissing !== bMissing) return aMissing ? 1 : -1;
        if (aMissing && bMissing) return a.index - b.index;
      }
      const cmp = col.compare(a.row, b.row);
      if (cmp !== 0) return cmp * factor;
      return a.index - b.index;
    })
    .map((item) => item.row);
}

function createSortableHead(columns, onSort) {
  const thead = document.createElement("thead");
  thead.setAttribute("role", "rowgroup");
  const trHead = document.createElement("tr");
  trHead.setAttribute("role", "row");
  for (const col of columns) {
    const th = document.createElement("th");
    th.setAttribute("scope", "col");
    th.setAttribute("role", "columnheader");
    th.setAttribute("data-col-key", col.key);
    if (col.sortable) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sort-header-btn";
      const labelSpan = document.createElement("span");
      labelSpan.className = "sort-header-label";
      labelSpan.textContent = col.label;
      const arrowSpan = document.createElement("span");
      arrowSpan.className = "sort-arrow";
      arrowSpan.setAttribute("aria-hidden", "true");
      btn.appendChild(labelSpan);
      btn.appendChild(arrowSpan);
      btn.addEventListener("click", () => onSort(col.key));
      th.appendChild(btn);
    } else {
      th.textContent = col.label;
    }
    trHead.appendChild(th);
  }
  thead.appendChild(trHead);
  return thead;
}

function updateTableHeadSort(thead, columns, state) {
  for (const th of thead.querySelectorAll("th[data-col-key]")) {
    const key = th.getAttribute("data-col-key");
    const col = columns.find((c) => c.key === key);
    if (!col?.sortable) continue;
    const arrowSpan = th.querySelector(".sort-arrow");
    if (col.key === state.sort) {
      th.setAttribute("aria-sort", state.dir === "asc" ? "ascending" : "descending");
      if (arrowSpan) arrowSpan.textContent = state.dir === "asc" ? "↑" : "↓";
    } else {
      th.removeAttribute("aria-sort");
      if (arrowSpan) arrowSpan.textContent = "";
    }
  }
}

function initMobileSortControls(slotId, prefix, columns, state, onSelectCol, onToggleDir) {
  const slot = document.getElementById(slotId);
  if (!slot) return null;
  slot.textContent = "";

  const wrap = document.createElement("div");
  wrap.className = "mobile-sort-controls";

  const label = document.createElement("label");
  label.className = "mobile-sort-label";
  const selectId = `${prefix}-sort-select`;
  label.setAttribute("for", selectId);
  label.textContent = T.sortBy;

  const select = document.createElement("select");
  select.id = selectId;
  select.className = "mobile-sort-select";
  for (const col of columns) {
    if (!col.sortable) continue;
    const opt = document.createElement("option");
    opt.value = col.key;
    opt.textContent = col.label;
    select.appendChild(opt);
  }
  select.addEventListener("change", () => onSelectCol(select.value));

  const dirBtn = document.createElement("button");
  dirBtn.type = "button";
  dirBtn.id = `${prefix}-sort-dir-btn`;
  dirBtn.className = "btn btn-secondary mobile-sort-dir";

  const dirLabel = document.createElement("span");
  const dirArrow = document.createElement("span");
  dirArrow.setAttribute("aria-hidden", "true");
  dirBtn.appendChild(dirLabel);
  dirBtn.appendChild(document.createTextNode(" "));
  dirBtn.appendChild(dirArrow);
  dirBtn.addEventListener("click", onToggleDir);

  wrap.appendChild(label);
  wrap.appendChild(select);
  wrap.appendChild(dirBtn);
  slot.appendChild(wrap);

  return () => {
    select.value = state.sort;
    dirLabel.textContent = state.dir === "asc" ? T.sortAscending : T.sortDescending;
    dirArrow.textContent = state.dir === "asc" ? "↑" : "↓";
  };
}

function handleHeaderSortClick(state, colKey, syncMobile, render) {
  if (!state.explicitSort || state.sort !== colKey) {
    state.sort = colKey;
    state.dir = "asc";
    state.explicitSort = true;
  } else {
    state.dir = state.dir === "asc" ? "desc" : "asc";
  }
  syncTableUrl(state);
  syncMobile?.();
  render();
}

function handleMobileSortSelect(state, colKey, syncMobile, render) {
  state.sort = colKey;
  state.dir = "asc";
  state.explicitSort = true;
  syncTableUrl(state);
  syncMobile?.();
  render();
}

function handleMobileDirToggle(state, syncMobile, render) {
  state.dir = state.dir === "asc" ? "desc" : "asc";
  state.explicitSort = true;
  syncTableUrl(state);
  syncMobile?.();
  render();
}

const MEETS_DEFAULTS = { sort: "dates", dir: "desc" };

const MEET_COLUMNS = [
  { key: "select", label: T.colSelect, sortable: false },
  {
    key: "meet",
    label: T.colMeet,
    sortable: true,
    compare: (a, b) =>
      TEXT_COLLATOR.compare(a.name, b.name) || TEXT_COLLATOR.compare(a.venue ?? "", b.venue ?? ""),
  },
  {
    key: "dates",
    label: T.colDates,
    sortable: true,
    isMissing: (row) => !row.startDate,
    compare: (a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0),
  },
  {
    key: "events",
    label: T.colEvents,
    sortable: true,
    compare: (a, b) => a.events - b.events,
  },
  {
    key: "dives",
    label: T.colDives,
    sortable: true,
    compare: (a, b) => a.dives - b.dives,
  },
  {
    key: "problems",
    label: T.colProblems,
    sortable: true,
    compare: (a, b) => a.problems - b.problems,
  },
  {
    key: "checks",
    label: T.colChecks,
    sortable: true,
    compare: (a, b) => meetReviewCount(a) - meetReviewCount(b),
  },
  {
    key: "status",
    label: T.colStatus,
    sortable: true,
    compare: (a, b) =>
      TEXT_COLLATOR.compare(
        a.published ? T.published : T.unpublished,
        b.published ? T.published : T.unpublished,
      ),
  },
  {
    key: "action",
    label: T.colAction,
    sortable: false,
  },
];

const MAX_BULK_MEETS = 100;
const meetsBulk = { publish: null, unpublish: null };

const meetsState = {
  q: "",
  sort: MEETS_DEFAULTS.sort,
  dir: MEETS_DEFAULTS.dir,
  explicitSort: false,
  records: [],
  loaded: false,
  status: "",
  season: "",
  checks: "",
  selected: new Set(),
  shown: [],
  syncMobile: null,
};

function meetSearchText(m, formattedDates) {
  return [m.name, m.venue, m.city, m.source, m.startDate, m.endDate, formattedDates]
    .filter(Boolean)
    .map(foldSearchText)
    .join(" ");
}

function buildMeetRow(m, formattedDates) {
  const tr = document.createElement("tr");
  tr.setAttribute("role", "row");
  tr.setAttribute("data-slug", m.slug);

  const tdSelect = document.createElement("td");
  tdSelect.className = "cell-select";
  tdSelect.setAttribute("role", "cell");
  tdSelect.setAttribute("data-label", T.colSelect);
  const target = document.createElement("label");
  target.className = "select-target";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "meet-select";
  box.checked = meetsState.selected.has(m.slug);
  box.setAttribute("aria-label", fmt(T.meetsSelectRow, { name: m.name }));
  box.addEventListener("change", () => {
    if (box.checked) meetsState.selected.add(m.slug);
    else meetsState.selected.delete(m.slug);
    clearPasteResult();
    updateBulkBar();
  });
  target.appendChild(box);
  tdSelect.appendChild(target);
  tr.appendChild(tdSelect);

  const tdMeet = document.createElement("td");
  tdMeet.className = "cell-primary";
  tdMeet.setAttribute("role", "cell");
  tdMeet.setAttribute("data-label", T.colMeet);
  const nameDiv = document.createElement("div");
  nameDiv.className = "meet-name";
  nameDiv.textContent = m.name;
  if (m.edited) {
    const editedBadge = document.createElement("span");
    editedBadge.className = "badge badge-edited";
    editedBadge.textContent = T.edited;
    nameDiv.appendChild(editedBadge);
  }
  tdMeet.appendChild(nameDiv);
  const place = [m.venue, m.city].filter(Boolean).join(", ");
  if (place) {
    const venueDiv = document.createElement("div");
    venueDiv.className = "meet-venue";
    venueDiv.textContent = place;
    tdMeet.appendChild(venueDiv);
  }
  if (m.source) {
    const sourceDiv = document.createElement("div");
    sourceDiv.className = "meet-source";
    sourceDiv.textContent = m.source;
    tdMeet.appendChild(sourceDiv);
  }
  tr.appendChild(tdMeet);

  const tdDates = document.createElement("td");
  tdDates.className = "cell-dates";
  tdDates.setAttribute("role", "cell");
  tdDates.setAttribute("data-label", T.colDates);
  tdDates.textContent = formattedDates;
  tr.appendChild(tdDates);

  const tdEvents = document.createElement("td");
  tdEvents.setAttribute("role", "cell");
  tdEvents.setAttribute("data-label", T.colEvents);
  tdEvents.textContent = String(m.events);
  tr.appendChild(tdEvents);

  const tdDives = document.createElement("td");
  tdDives.setAttribute("role", "cell");
  tdDives.setAttribute("data-label", T.colDives);
  tdDives.textContent = String(m.dives);
  tr.appendChild(tdDives);

  const tdProblems = document.createElement("td");
  tdProblems.setAttribute("role", "cell");
  tdProblems.setAttribute("data-label", T.colProblems);
  tdProblems.textContent = String(m.problems);
  tr.appendChild(tdProblems);

  const tdChecks = document.createElement("td");
  tdChecks.setAttribute("role", "cell");
  tdChecks.setAttribute("data-label", T.colChecks);
  const checksBox = document.createElement("div");
  checksBox.className = "meet-checks";
  const checksBadge = document.createElement("span");
  const reviewCount = meetReviewCount(m);
  const checkLines = meetCheckLines(m);
  if (reviewCount === 0) {
    checksBadge.className = "badge badge-clean";
    checksBadge.textContent = T.meetsChecksClean;
  } else {
    checksBadge.className = "badge badge-review";
    checksBadge.textContent = countText("meetsChecksReview", reviewCount);
    checksBadge.title = checkLines.join("\n");
  }
  checksBox.appendChild(checksBadge);
  if (reviewCount > 0) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "btn btn-secondary btn-sm meet-checks-open";
    openBtn.textContent = T.meetChecksButton;
    openBtn.setAttribute("aria-label", fmt(T.meetChecksButtonLabel, { name: m.name }));
    openBtn.addEventListener("click", () => openMeetChecksDialog(m, openBtn));
    checksBox.appendChild(openBtn);
  }
  tdChecks.appendChild(checksBox);
  tr.appendChild(tdChecks);

  const tdStatus = document.createElement("td");
  tdStatus.setAttribute("role", "cell");
  tdStatus.setAttribute("data-label", T.colStatus);
  const badge = document.createElement("span");
  badge.className = m.published ? "badge badge-published" : "badge badge-unpublished";
  badge.textContent = m.published ? T.published : T.unpublished;
  tdStatus.appendChild(badge);
  tr.appendChild(tdStatus);

  const tdAction = document.createElement("td");
  tdAction.className = "cell-action";
  tdAction.setAttribute("role", "cell");
  tdAction.setAttribute("data-label", T.colAction);
  const actions = document.createElement("div");
  actions.className = "row-actions";

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn btn-secondary btn-sm";
  editBtn.textContent = T.edit;
  editBtn.addEventListener("click", () => openMeetEditDialog(m));

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = m.published ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";
  toggleBtn.textContent = m.published ? T.unpublish : T.publish;
  toggleBtn.addEventListener("click", async () => {
    if (m.published) {
      openMeetUnpublishDialog(m, toggleBtn);
      return;
    }
    toggleBtn.disabled = true;
    try {
      await postJson(`/admin/api/meets/${m.slug}/publish`, { published: true });
      showNotice(T.meetPublished);
      await loadMeets();
    } catch (err) {
      toggleBtn.disabled = false;
      await actionFailed(err, loadMeets);
    }
  });

  actions.appendChild(editBtn);
  actions.appendChild(toggleBtn);
  tdAction.appendChild(actions);
  tr.appendChild(tdAction);

  return tr;
}

function renderMeets() {
  updateMeetsFiltersToggle();
  const listEl = document.getElementById("meets-list");
  if (!listEl || !meetsState.loaded) return;

  const countEl = document.getElementById("meets-result-count");
  const total = meetsState.records.length;

  if (total === 0) {
    if (countEl) countEl.textContent = fmt(T.meetsResultCount, { count: 0, total: 0 });
    listEl.textContent = "";
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "empty-state";
    emptyMsg.textContent = T.noMeets;
    listEl.appendChild(emptyMsg);
    meetsState.shown = [];
    meetsState.selected.clear();
    updateBulkBar();
    return;
  }

  const foldedQuery = foldSearchText(meetsState.q.trim());
  const filtered = meetsState.records.filter((m) => {
    if (meetsState.status === "published" && !m.published) return false;
    if (meetsState.status === "unpublished" && m.published) return false;
    if (meetsState.season && meetSeason(m.startDate) !== meetsState.season) return false;
    if (!meetPassesChecks(m, meetsState.checks)) return false;
    if (!foldedQuery) return true;
    const formattedDates = formatMeetDates(m.startDate, m.endDate);
    return meetSearchText(m, formattedDates).includes(foldedQuery);
  });

  const shownSlugs = new Set(filtered.map((m) => m.slug));
  for (const slug of meetsState.selected) {
    if (!shownSlugs.has(slug)) meetsState.selected.delete(slug);
  }
  meetsState.shown = filtered;
  updateBulkBar();

  if (countEl) {
    countEl.textContent = fmt(T.meetsResultCount, { count: filtered.length, total });
  }

  const sorted = sortRows(filtered, MEET_COLUMNS, meetsState.sort, meetsState.dir);

  let table = listEl.querySelector("table.meets-table");
  let thead = table?.querySelector("thead");
  let tbody = table?.querySelector("tbody");

  if (!table || !thead || !tbody) {
    listEl.textContent = "";
    table = document.createElement("table");
    table.className = "meets-table";
    table.setAttribute("role", "table");
    thead = createSortableHead(MEET_COLUMNS, (colKey) =>
      handleHeaderSortClick(meetsState, colKey, meetsState.syncMobile, renderMeets),
    );
    tbody = document.createElement("tbody");
    tbody.setAttribute("role", "rowgroup");
    table.appendChild(thead);
    table.appendChild(tbody);
    listEl.appendChild(table);
  }

  updateTableHeadSort(thead, MEET_COLUMNS, meetsState);
  tbody.textContent = "";

  if (sorted.length === 0) {
    const tr = document.createElement("tr");
    tr.className = "empty-match-row";
    tr.setAttribute("role", "row");
    const td = document.createElement("td");
    td.className = "empty-match-cell";
    td.setAttribute("role", "cell");
    td.colSpan = MEET_COLUMNS.length;
    td.textContent = T.noMatchingMeets;
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const m of sorted) {
    const formattedDates = formatMeetDates(m.startDate, m.endDate);
    tbody.appendChild(buildMeetRow(m, formattedDates));
  }
}

async function loadMeets() {
  const listEl = document.getElementById("meets-list");
  if (!listEl) return;

  try {
    const res = await fetch("/admin/api/meets", { credentials: "same-origin" });
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const data = await res.json();
    meetsState.records = Array.isArray(data.meets) ? data.meets : [];
    meetsState.loaded = true;
    fillMeetSeasonOptions();
    renderMeets();
  } catch (err) {
    meetsState.loaded = false;
    listEl.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

function clearPasteResult() {
  const el = document.getElementById("meets-paste-result");
  if (el) el.textContent = "";
}

function setMeetsFilterInputs() {
  const search = document.getElementById("meets-search-input");
  const status = document.getElementById("meets-status-filter");
  const season = document.getElementById("meets-season-filter");
  const checks = document.getElementById("meets-checks-filter");
  if (search) search.value = meetsState.q;
  if (status) status.value = meetsState.status;
  if (season) season.value = meetsState.season;
  if (checks) checks.value = meetsState.checks;
  updateMeetsFiltersToggle();
}

/** Names the phone filters button, with the number of filters set (status, season, checks). */
function updateMeetsFiltersToggle() {
  const toggle = document.getElementById("meets-filters-toggle");
  if (!toggle) return;
  const count = [meetsState.status, meetsState.season, meetsState.checks].filter(Boolean).length;
  toggle.textContent = count > 0 ? fmt(T.meetsFiltersToggleCount, { count }) : T.meetsFiltersToggle;
}

/** Opens and closes the filters and sort under the phone filters button. */
function initMeetsFiltersToggle() {
  const toggle = document.getElementById("meets-filters-toggle");
  const filters = document.getElementById("meets-filters");
  if (!toggle || !filters) return;
  toggle.addEventListener("click", () => {
    const open = !filters.classList.contains("is-open");
    filters.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  });
}

/** Fills the season list from the loaded meets: newest first, then "no date" when one has none. */
function fillMeetSeasonOptions() {
  const select = document.getElementById("meets-season-filter");
  if (!select) return;
  const seasons = new Set(meetsState.records.map((m) => meetSeason(m.startDate)));
  const values = [...seasons]
    .filter((s) => s !== "none")
    .sort()
    .reverse();
  if (seasons.has("none")) values.push("none");
  while (select.options.length > 1) select.remove(1);
  for (const value of values) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = value === "none" ? T.meetsSeasonNone : value;
    select.appendChild(opt);
  }
  if (meetsState.season && !values.includes(meetsState.season)) {
    meetsState.season = "";
    syncTableUrl(meetsState);
  }
  select.value = meetsState.season;
}

function closeBulkConfirm() {
  const actions = document.getElementById("meets-bulk-actions");
  const open = actions?.querySelector(".confirm-group");
  if (!actions || !open) return;
  open.remove();
  actions.append(meetsBulk.publish, meetsBulk.unpublish);
}

/** Shows the bar while a meet is selected, enables Publish / Unpublish for 1 to 100, and sets "Select all shown". */
function updateBulkBar() {
  const bar = document.getElementById("meets-bulk-bar");
  if (!bar || !meetsBulk.publish) return;
  closeBulkConfirm();
  const n = meetsState.selected.size;
  const tooMany = n > MAX_BULK_MEETS;
  bar.hidden = n === 0;
  document.getElementById("meets-selected-count").textContent = countText("meetsSelected", n);
  document.getElementById("meets-too-many").hidden = !tooMany;
  meetsBulk.publish.disabled = n === 0 || tooMany;
  meetsBulk.unpublish.disabled = n === 0 || tooMany;
  const selectAll = document.getElementById("meets-select-all");
  if (selectAll) {
    const shown = meetsState.shown.length;
    const picked = meetsState.shown.filter((m) => meetsState.selected.has(m.slug)).length;
    selectAll.disabled = shown === 0;
    selectAll.checked = shown > 0 && picked === shown;
    selectAll.indeterminate = picked > 0 && picked < shown;
  }
}

function openBulkConfirm(published) {
  const actions = document.getElementById("meets-bulk-actions");
  const slugs = [...meetsState.selected];
  if (!actions || slugs.length === 0 || slugs.length > MAX_BULK_MEETS) return;
  meetsBulk.publish.remove();
  meetsBulk.unpublish.remove();

  const confirmSpan = document.createElement("span");
  confirmSpan.className = "confirm-group";
  const promptText = document.createElement("span");
  promptText.textContent = `${countText(published ? "meetsConfirmPublish" : "meetsConfirmUnpublish", slugs.length)} `;

  const yesBtn = document.createElement("button");
  yesBtn.type = "button";
  yesBtn.id = "meets-bulk-confirm-yes";
  yesBtn.className = published ? "btn btn-primary btn-sm" : "btn btn-danger btn-sm";
  yesBtn.textContent = published ? T.meetsYesPublish : T.meetsYesUnpublish;
  yesBtn.addEventListener("click", async () => {
    yesBtn.disabled = true;
    try {
      const result = await postJson("/admin/api/meets/publish", { slugs, published });
      meetsState.selected.clear();
      showNotice(
        countText(
          published ? "meetsPublishedCount" : "meetsUnpublishedCount",
          Number(result?.changed ?? 0),
        ),
      );
      await loadMeets();
    } catch (err) {
      yesBtn.disabled = false;
      await actionFailed(err, loadMeets);
    }
  });

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.id = "meets-bulk-confirm-cancel";
  cancelBtn.className = "btn btn-secondary btn-sm";
  cancelBtn.textContent = T.cancel;
  cancelBtn.addEventListener("click", () => closeBulkConfirm());

  confirmSpan.appendChild(promptText);
  confirmSpan.appendChild(yesBtn);
  confirmSpan.appendChild(cancelBtn);
  actions.appendChild(confirmSpan);
}

/** Selects every listed meet whose slug the pasted text holds, after showing all meets. */
function applyPastedSlugs() {
  const input = document.getElementById("meets-paste-input");
  const resultEl = document.getElementById("meets-paste-result");
  if (!input || !resultEl || !meetsState.loaded) return;
  const pasted = slugsInText(input.value);
  const known = new Set(meetsState.records.map((m) => m.slug));
  const matched = pasted.filter((slug) => known.has(slug));
  meetsState.status = "";
  meetsState.season = "";
  meetsState.checks = "";
  meetsState.q = "";
  setMeetsFilterInputs();
  syncTableUrl(meetsState);
  meetsState.selected = new Set(matched);
  renderMeets();
  resultEl.textContent = fmt(T.meetsPasteResult, {
    matched: NUMBER_FORMATTER.format(matched.length),
    missing: NUMBER_FORMATTER.format(pasted.length - matched.length),
  });
}

function initMeetsBulk() {
  meetsBulk.publish = document.getElementById("meets-bulk-publish");
  meetsBulk.unpublish = document.getElementById("meets-bulk-unpublish");
  const bar = document.getElementById("meets-bulk-bar");
  const status = document.getElementById("meets-status-filter");
  const season = document.getElementById("meets-season-filter");
  const checks = document.getElementById("meets-checks-filter");
  const selectAll = document.getElementById("meets-select-all");
  const pasteApply = document.getElementById("meets-paste-apply");
  if (!bar || !meetsBulk.publish || !meetsBulk.unpublish) return;

  meetsBulk.publish.addEventListener("click", () => openBulkConfirm(true));
  meetsBulk.unpublish.addEventListener("click", () => openBulkConfirm(false));
  status?.addEventListener("change", () => {
    meetsState.status = status.value;
    syncTableUrl(meetsState);
    renderMeets();
  });
  season?.addEventListener("change", () => {
    meetsState.season = season.value;
    syncTableUrl(meetsState);
    renderMeets();
  });
  checks?.addEventListener("change", () => {
    meetsState.checks = checks.value;
    syncTableUrl(meetsState);
    renderMeets();
  });
  selectAll?.addEventListener("change", () => {
    for (const m of meetsState.shown) {
      if (selectAll.checked) meetsState.selected.add(m.slug);
      else meetsState.selected.delete(m.slug);
    }
    clearPasteResult();
    renderMeets();
  });
  pasteApply?.addEventListener("click", applyPastedSlugs);
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      document.documentElement.style.setProperty("--bulk-bar-height", `${bar.offsetHeight}px`);
    }).observe(bar);
  }
}

const DIVERS_DEFAULTS = { sort: "name", dir: "asc" };

const DIVER_COLUMNS = [
  {
    key: "name",
    label: T.colName,
    sortable: true,
    compare: (a, b) => TEXT_COLLATOR.compare(a.displayName, b.displayName),
  },
  {
    key: "sex",
    label: T.colSex,
    sortable: true,
    compare: (a, b) => TEXT_COLLATOR.compare(a.sex ?? "", b.sex ?? ""),
  },
  {
    key: "status",
    label: T.colStatus,
    sortable: true,
    compare: (a, b) =>
      TEXT_COLLATOR.compare(a.hidden ? T.hidden : T.visible, b.hidden ? T.hidden : T.visible),
  },
  {
    key: "action",
    label: T.colAction,
    sortable: false,
  },
];

const diversState = {
  q: "",
  sort: DIVERS_DEFAULTS.sort,
  dir: DIVERS_DEFAULTS.dir,
  explicitSort: false,
  records: [],
  hasMore: false,
  loaded: false,
  lastFetchedQuery: "",
  requestSeq: 0,
  syncMobile: null,
};

function buildDiverRow(d) {
  const tr = document.createElement("tr");
  tr.setAttribute("role", "row");
  tr.setAttribute("data-diver-id", d.id);

  const tdName = document.createElement("td");
  tdName.className = "cell-primary";
  tdName.setAttribute("role", "cell");
  tdName.setAttribute("data-label", T.colName);
  // Quebec is the usual one; another province tells namesakes apart.
  tdName.textContent =
    d.province && d.province !== "QC" ? `${d.displayName} · ${d.province}` : d.displayName;
  tr.appendChild(tdName);

  const tdSex = document.createElement("td");
  tdSex.setAttribute("role", "cell");
  tdSex.setAttribute("data-label", T.colSex);
  tdSex.textContent = d.sex;
  tr.appendChild(tdSex);

  const tdStatus = document.createElement("td");
  tdStatus.setAttribute("role", "cell");
  tdStatus.setAttribute("data-label", T.colStatus);
  if (d.hidden) {
    const badge = document.createElement("span");
    badge.className = "badge badge-hidden";
    badge.textContent = T.hidden;
    tdStatus.appendChild(badge);
  } else {
    tdStatus.textContent = T.visible;
  }
  tr.appendChild(tdStatus);

  const tdAction = document.createElement("td");
  tdAction.className = "cell-action";
  tdAction.setAttribute("role", "cell");
  tdAction.setAttribute("data-label", T.colAction);
  const actions = document.createElement("div");
  actions.className = "row-actions";

  const renameBtn = document.createElement("button");
  renameBtn.type = "button";
  renameBtn.className = "btn btn-secondary btn-sm";
  renameBtn.textContent = T.rename;
  renameBtn.addEventListener("click", () => {
    openRenameDialog({
      title: T.renameDiverTitle,
      current: d.displayName,
      url: `/admin/api/divers/${d.id}/rename`,
      bodyKey: "displayName",
      successText: T.diverRenamed,
      onDone: () => searchDivers({ commitUrl: false }),
    });
  });
  actions.appendChild(renameBtn);

  const mergeBtn = document.createElement("button");
  mergeBtn.type = "button";
  mergeBtn.className = "btn btn-secondary btn-sm";
  mergeBtn.textContent = T.diverMergeInto;
  mergeBtn.addEventListener("click", () => openDiverMergePicker(d, tdAction, actions));
  actions.appendChild(mergeBtn);

  if (d.hidden) {
    const unhideBtn = document.createElement("button");
    unhideBtn.type = "button";
    unhideBtn.className = "btn btn-secondary btn-sm";
    unhideBtn.textContent = T.unhide;
    unhideBtn.addEventListener("click", async () => {
      unhideBtn.disabled = true;
      try {
        await postJson(`/admin/api/divers/${d.id}/unhide`, {});
        showNotice(fmt(T.diverUnhidden, { name: d.displayName }));
        await searchDivers({ commitUrl: false });
      } catch (err) {
        unhideBtn.disabled = false;
        await actionFailed(err, () => searchDivers({ commitUrl: false }));
      }
    });
    actions.appendChild(unhideBtn);
  } else {
    appendConfirmButton(
      actions,
      T.hide,
      T.yesHide,
      async () => {
        await postJson(`/admin/api/divers/${d.id}/hide`, {});
        showNotice(fmt(T.diverHidden, { name: d.displayName }));
        await Promise.all([searchDivers({ commitUrl: false }), loadHideRequests()]);
      },
      () => searchDivers({ commitUrl: false }),
    );
  }
  tdAction.appendChild(actions);
  tr.appendChild(tdAction);

  return tr;
}

/** A button in `actions` that asks to confirm before it runs `action`; `reload` follows a stale row. */
function appendConfirmButton(actions, label, yesLabel, action, reload) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-secondary btn-sm";
  button.textContent = label;

  button.addEventListener("click", () => {
    const confirmSpan = document.createElement("span");
    confirmSpan.className = "confirm-group";

    const promptText = document.createElement("span");
    promptText.textContent = `${T.confirm} `;

    const yesBtn = document.createElement("button");
    yesBtn.type = "button";
    yesBtn.className = "btn btn-danger btn-sm";
    yesBtn.textContent = yesLabel;
    yesBtn.addEventListener("click", async () => {
      yesBtn.disabled = true;
      try {
        await action();
      } catch (err) {
        yesBtn.disabled = false;
        await actionFailed(err, reload);
      }
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-secondary btn-sm";
    cancelBtn.textContent = T.cancel;
    cancelBtn.addEventListener("click", () => {
      confirmSpan.replaceWith(button);
    });

    confirmSpan.append(promptText, yesBtn, cancelBtn);
    button.replaceWith(confirmSpan);
  });

  actions.appendChild(button);
}

/** The open requests from the app to hide a profile, oldest first. */
function renderHideRequests(list) {
  const el = document.getElementById("hide-requests-list");
  if (!el) return;
  el.textContent = "";
  if (list.length === 0) {
    appendParagraph(el, "empty-state", T.hideRequestsNone);
    return;
  }
  const ul = document.createElement("ul");
  ul.className = "item-list";
  for (const r of list) {
    const item = document.createElement("li");
    item.className = "item-row";
    const text = document.createElement("div");
    text.className = "item-text";
    const name = document.createElement("div");
    name.className = "item-name";
    if (r.diverId) {
      const link = document.createElement("a");
      link.href = `/admin/divers?q=${encodeURIComponent(r.diverId)}`;
      link.textContent = r.displayName;
      name.appendChild(link);
    } else {
      name.textContent = T.hideRequestGone;
    }
    text.appendChild(name);
    const meta = document.createElement("div");
    meta.className = "item-meta";
    const created = new Date(r.createdAt);
    const mail = document.createElement("a");
    mail.href = `mailto:${encodeURIComponent(r.email)}`;
    mail.textContent = r.email;
    meta.append(mail, ` · ${MERGE_TIME_FORMATTER.format(created)}`);
    text.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "row-actions";
    if (r.hidden) {
      const state = document.createElement("span");
      state.textContent = T.hidden;
      actions.appendChild(state);
    } else if (r.diverId) {
      appendConfirmButton(
        actions,
        T.hide,
        T.yesHide,
        async () => {
          await postJson(`/admin/api/divers/${r.diverId}/hide`, {});
          showNotice(fmt(T.diverHidden, { name: r.displayName }));
          await loadHideRequests();
        },
        loadHideRequests,
      );
    }
    appendConfirmButton(
      actions,
      T.hideRequestClose,
      T.yesClose,
      async () => {
        await postJson(`/admin/api/hide-requests/${r.id}/close`, {});
        showNotice(T.hideRequestClosed);
        await loadHideRequests();
      },
      loadHideRequests,
    );
    item.append(text, actions);
    ul.appendChild(item);
  }
  el.appendChild(ul);
}

async function loadHideRequests() {
  const el = document.getElementById("hide-requests-list");
  if (!el) return;
  try {
    const res = await fetch("/admin/api/hide-requests", { credentials: "same-origin" });
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    renderHideRequests((await res.json()).requests);
  } catch (err) {
    el.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

/** The requests from the app to delete the sender's sign-in, oldest first. */
function renderSignInRemovals(list) {
  const el = document.getElementById("sign-in-removals-list");
  if (!el) return;
  el.textContent = "";
  if (list.length === 0) {
    appendParagraph(el, "empty-state", T.signInRemovalsNone);
    return;
  }
  const ul = document.createElement("ul");
  ul.className = "item-list";
  for (const r of list) {
    const item = document.createElement("li");
    item.className = "item-row";
    const text = document.createElement("div");
    text.className = "item-text";
    const mail = document.createElement("a");
    mail.className = "item-name";
    mail.href = `mailto:${encodeURIComponent(r.email)}`;
    mail.textContent = r.email;
    text.appendChild(mail);
    appendParagraph(text, "item-meta", MERGE_TIME_FORMATTER.format(new Date(r.createdAt)));
    appendParagraph(text, "item-meta", fmt(T.signInRemovalSteps, { email: r.email }));
    const actions = document.createElement("div");
    actions.className = "row-actions";
    appendConfirmButton(
      actions,
      T.signInRemovalDone,
      T.yesDone,
      async () => {
        await postJson(`/admin/api/sign-in-removals/${r.id}/done`, {});
        showNotice(T.signInRemovalClosed);
        await loadSignInRemovals();
      },
      loadSignInRemovals,
    );
    item.append(text, actions);
    ul.appendChild(item);
  }
  el.appendChild(ul);
}

async function loadSignInRemovals() {
  const el = document.getElementById("sign-in-removals-list");
  if (!el) return;
  try {
    const res = await fetch("/admin/api/sign-in-removals", { credentials: "same-origin" });
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    renderSignInRemovals((await res.json()).requests);
  } catch (err) {
    el.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

/** Inline picker on a Divers row: search the diver to keep, confirm, then merge this diver into it. */
function openDiverMergePicker(d, cell, actions) {
  actions.hidden = true;

  const picker = document.createElement("div");
  picker.className = "merge-picker";
  let seq = 0;
  const close = () => {
    seq++;
    picker.remove();
    actions.hidden = false;
  };

  const inputId = `merge-search-${d.id}`;
  const label = document.createElement("label");
  label.setAttribute("for", inputId);
  label.textContent = T.diverMergeKeepLabel;

  const form = document.createElement("form");
  form.className = "search-row";
  const input = document.createElement("input");
  input.type = "search";
  input.id = inputId;
  input.placeholder = T.searchPlaceholder;
  input.setAttribute("autocomplete", "off");
  const searchBtn = document.createElement("button");
  searchBtn.type = "submit";
  searchBtn.className = "btn btn-secondary btn-sm";
  searchBtn.textContent = T.search;
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn btn-secondary btn-sm";
  cancelBtn.textContent = T.cancel;
  cancelBtn.addEventListener("click", close);
  form.append(input, searchBtn, cancelBtn);

  const results = document.createElement("div");
  results.className = "merge-picker-results";
  results.setAttribute("aria-live", "polite");

  picker.append(label, form, results);
  cell.appendChild(picker);
  input.focus();

  const showConfirm = (k) => {
    results.textContent = "";
    const group = document.createElement("div");
    group.className = "confirm-group merge-confirm";

    const text = document.createElement("p");
    text.className = "merge-confirm-text";
    let message = fmt(T.diverMergeConfirm, { discarded: d.displayName, kept: k.displayName });
    if (d.hidden || k.hidden) {
      message += ` ${fmt(T.diverMergeHiddenNote, { kept: k.displayName })}`;
    }
    text.textContent = message;

    const yesBtn = document.createElement("button");
    yesBtn.type = "button";
    yesBtn.className = "btn btn-danger btn-sm";
    yesBtn.textContent = T.diverMergeYes;
    yesBtn.addEventListener("click", async () => {
      yesBtn.disabled = true;
      try {
        await postJson(`/admin/api/divers/${d.id}/merge`, { keepDiverId: k.id });
        showNotice(fmt(T.diverMerged, { discarded: d.displayName, kept: k.displayName }));
        await searchDivers({ commitUrl: false });
      } catch (err) {
        if (err instanceof HttpError && err.code === "divers_share_entry") {
          showNotice(T.diverMergeShareEntry, true);
          close();
          return;
        }
        yesBtn.disabled = false;
        await actionFailed(err, () => searchDivers({ commitUrl: false }));
      }
    });

    const noBtn = document.createElement("button");
    noBtn.type = "button";
    noBtn.className = "btn btn-secondary btn-sm";
    noBtn.textContent = T.cancel;
    noBtn.addEventListener("click", close);

    group.append(text, yesBtn, noBtn);
    results.appendChild(group);
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const q = input.value.trim();
    const mySeq = ++seq;
    if (!q) {
      results.textContent = "";
      return;
    }
    results.textContent = T.searching;
    try {
      const res = await fetch(`/admin/api/divers?q=${encodeURIComponent(q)}`);
      if (mySeq !== seq) return;
      if (!res.ok) {
        results.textContent = "";
        showNotice(fmt(T.httpError, { status: res.status }), true);
        return;
      }
      const data = await res.json();
      if (mySeq !== seq) return;
      const divers = Array.isArray(data.divers) ? data.divers.filter((k) => k.id !== d.id) : [];
      results.textContent = "";
      if (divers.length === 0) {
        const p = document.createElement("p");
        p.className = "empty-state";
        p.textContent = T.noDivers;
        results.appendChild(p);
        return;
      }
      const list = document.createElement("ul");
      list.className = "item-list";
      for (const k of divers) {
        const li = document.createElement("li");
        const pick = document.createElement("button");
        pick.type = "button";
        pick.className = "btn btn-secondary btn-sm merge-pick";
        pick.textContent = `${k.displayName} (${k.sex})${k.hidden ? ` · ${T.hidden}` : ""}`;
        pick.addEventListener("click", () => showConfirm(k));
        li.appendChild(pick);
        list.appendChild(li);
      }
      results.appendChild(list);
      if (data.hasMore) {
        const more = document.createElement("p");
        more.className = "has-more-msg";
        more.textContent = T.tooMany;
        results.appendChild(more);
      }
    } catch (err) {
      if (mySeq !== seq) return;
      results.textContent = "";
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  });
}

function renderDivers() {
  const resultsContainer = document.getElementById("divers-results");
  if (!resultsContainer || !diversState.loaded) return;

  if (diversState.records.length === 0) {
    resultsContainer.textContent = "";
    const p = document.createElement("p");
    p.className = "empty-state";
    p.textContent = T.noDivers;
    resultsContainer.appendChild(p);
    return;
  }

  const sorted = sortRows(diversState.records, DIVER_COLUMNS, diversState.sort, diversState.dir);

  let table = resultsContainer.querySelector("table.divers-table");
  let thead = table?.querySelector("thead");
  let tbody = table?.querySelector("tbody");

  if (!table || !thead || !tbody) {
    resultsContainer.textContent = "";
    table = document.createElement("table");
    table.className = "divers-table";
    table.setAttribute("role", "table");
    thead = createSortableHead(DIVER_COLUMNS, (colKey) =>
      handleHeaderSortClick(diversState, colKey, diversState.syncMobile, renderDivers),
    );
    tbody = document.createElement("tbody");
    tbody.setAttribute("role", "rowgroup");
    table.appendChild(thead);
    table.appendChild(tbody);
    resultsContainer.appendChild(table);
  }

  updateTableHeadSort(thead, DIVER_COLUMNS, diversState);
  tbody.textContent = "";

  for (const d of sorted) {
    tbody.appendChild(buildDiverRow(d));
  }

  const existingMore = resultsContainer.querySelector(".has-more-msg");
  if (diversState.hasMore && !existingMore) {
    const moreMsg = document.createElement("p");
    moreMsg.className = "has-more-msg";
    moreMsg.textContent = T.tooMany;
    resultsContainer.appendChild(moreMsg);
  } else if (!diversState.hasMore && existingMore) {
    existingMore.remove();
  }
}

async function searchDivers({ commitUrl = true } = {}) {
  const input = document.getElementById("diver-search-input");
  const resultsContainer = document.getElementById("divers-results");
  if (!input || !resultsContainer) return;

  const query = (commitUrl ? input.value : diversState.q).trim();
  diversState.q = query;
  if (commitUrl) {
    syncTableUrl(diversState);
  }

  const reqId = ++diversState.requestSeq;

  if (!query) {
    diversState.lastFetchedQuery = "";
    diversState.records = [];
    diversState.hasMore = false;
    diversState.loaded = false;
    resultsContainer.textContent = "";
    return;
  }

  resultsContainer.textContent = T.searching;

  try {
    const res = await fetch(`/admin/api/divers?q=${encodeURIComponent(query)}`);
    if (reqId !== diversState.requestSeq) return;
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const data = await res.json();
    if (reqId !== diversState.requestSeq) return;

    diversState.lastFetchedQuery = query;
    diversState.records = Array.isArray(data.divers) ? data.divers : [];
    diversState.hasMore = Boolean(data.hasMore);
    diversState.loaded = true;
    renderDivers();
  } catch (err) {
    if (reqId !== diversState.requestSeq) return;
    diversState.loaded = false;
    resultsContainer.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

function reconcileMeetsFromLocation() {
  const input = document.getElementById("meets-search-input");
  if (!input) return;
  const restored = readTableStateFromUrl(MEETS_DEFAULTS, MEET_COLUMNS);
  meetsState.q = restored.q;
  meetsState.sort = restored.sort;
  meetsState.dir = restored.dir;
  meetsState.explicitSort = restored.explicitSort;
  const params = new URL(location.href).searchParams;
  const status = params.get("status");
  const season = params.get("season");
  const checks = params.get("checks");
  meetsState.status = status === "published" || status === "unpublished" ? status : "";
  meetsState.season =
    season !== null && (/^\d{4}-\d{4}$/.test(season) || season === "none") ? season : "";
  meetsState.checks = checks === "clean" || checks === "review" ? checks : "";
  setMeetsFilterInputs();
  meetsState.syncMobile?.();
  updateLangSwitchLinks();
  if (meetsState.loaded) {
    fillMeetSeasonOptions();
    renderMeets();
  }
}

function reconcileDiversFromLocation() {
  const input = document.getElementById("diver-search-input");
  const resultsContainer = document.getElementById("divers-results");
  if (!input || !resultsContainer) return;
  diversState.requestSeq++;
  const restored = readTableStateFromUrl(DIVERS_DEFAULTS, DIVER_COLUMNS);
  diversState.q = restored.q;
  diversState.sort = restored.sort;
  diversState.dir = restored.dir;
  diversState.explicitSort = restored.explicitSort;
  input.value = restored.q;
  diversState.syncMobile?.();
  updateLangSwitchLinks();

  const trimmed = restored.q.trim();
  if (!trimmed) {
    diversState.lastFetchedQuery = "";
    diversState.records = [];
    diversState.hasMore = false;
    diversState.loaded = false;
    resultsContainer.textContent = "";
    return;
  }
  if (diversState.loaded && trimmed === diversState.lastFetchedQuery) {
    renderDivers();
  } else {
    searchDivers({ commitUrl: false });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const shell = document.querySelector(".admin-shell");
  const toggleBtn = document.getElementById("rail-toggle-btn");
  const initialsBtn = document.getElementById("rail-initials-expand");

  const setRailCollapsed = (collapsed, { persist = false } = {}) => {
    if (!shell) return;
    const mode = collapsed ? "collapsed" : "expanded";
    shell.setAttribute("data-rail", mode);
    if (toggleBtn) {
      const label = collapsed ? T.expandRail : T.collapseRail;
      toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      toggleBtn.setAttribute("aria-label", label);
      const tip = toggleBtn.querySelector(".rail-tooltip");
      if (tip) tip.textContent = label;
    }
    if (persist) {
      const secure = location.protocol === "https:" ? "; Secure" : "";
      // biome-ignore lint/suspicious/noDocumentCookie: synchronous cookie write keeps SSR first-paint in sync on immediate navigation
      document.cookie = `diveten-admin-rail=${mode}; Path=/admin; Max-Age=31536000; SameSite=Lax${secure}`;
    }
  };

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      const isCollapsed = shell?.getAttribute("data-rail") === "collapsed";
      setRailCollapsed(!isCollapsed, { persist: true });
    });
  }

  if (initialsBtn) {
    initialsBtn.addEventListener("click", (e) => {
      setRailCollapsed(false, { persist: true });
      if (e.detail === 0) {
        toggleBtn?.focus();
      }
    });
  }

  initMeetEditDialog();
  initRenameDialog();
  initMeetChecksDialog();
  initMeetUnpublishDialog();

  // Tablets: the tab strip scrolls sideways; open it on the current page's tab.
  document
    .querySelector('.tab-strip [aria-current="page"]')
    ?.scrollIntoView({ behavior: "instant", block: "nearest", inline: "center" });

  if (document.getElementById("meets-list")) {
    meetsState.syncMobile = initMobileSortControls(
      "meets-mobile-sort",
      "meets",
      MEET_COLUMNS,
      meetsState,
      (colKey) => handleMobileSortSelect(meetsState, colKey, meetsState.syncMobile, renderMeets),
      () => handleMobileDirToggle(meetsState, meetsState.syncMobile, renderMeets),
    );
    reconcileMeetsFromLocation();
    initMeetsFiltersToggle();
    const meetsSearchInput = document.getElementById("meets-search-input");
    if (meetsSearchInput) {
      meetsSearchInput.addEventListener("input", () => {
        meetsState.q = meetsSearchInput.value;
        syncTableUrl(meetsState);
        renderMeets();
      });
    }
    initMeetsBulk();
    loadMeets();
  }

  if (document.getElementById("candidates-list") || document.getElementById("merge-clubs-form")) {
    loadState().then((loaded) => {
      if (loaded) markLinkedItem();
    });
  }

  if (document.getElementById("status-runs")) {
    loadStatus();
  }

  const adminMenu = document.getElementById("admin-menu");
  if (adminMenu && typeof adminMenu.hidePopover === "function") {
    const desktopMq = window.matchMedia("(min-width: 1280px)");
    const closeOnDesktop = (matches) => {
      if (matches && adminMenu.matches(":popover-open")) {
        adminMenu.hidePopover();
      }
    };
    desktopMq.addEventListener("change", (e) => closeOnDesktop(e.matches));
    closeOnDesktop(desktopMq.matches);
  }

  initClubMerge();
  initClubUndoDialog();

  if (document.getElementById("divers-results")) {
    loadHideRequests();
    loadSignInRemovals();
    diversState.syncMobile = initMobileSortControls(
      "divers-mobile-sort",
      "divers",
      DIVER_COLUMNS,
      diversState,
      (colKey) => handleMobileSortSelect(diversState, colKey, diversState.syncMobile, renderDivers),
      () => handleMobileDirToggle(diversState, diversState.syncMobile, renderDivers),
    );
    reconcileDiversFromLocation();

    const searchBtn = document.getElementById("diver-search-button");
    if (searchBtn) {
      searchBtn.addEventListener("click", () => searchDivers({ commitUrl: true }));
    }

    const searchInput = document.getElementById("diver-search-input");
    if (searchInput) {
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          searchDivers({ commitUrl: true });
        }
      });
    }
  }

  window.addEventListener("popstate", () => {
    if (document.getElementById("meets-list")) reconcileMeetsFromLocation();
    if (document.getElementById("divers-results")) reconcileDiversFromLocation();
  });

  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    if (document.getElementById("meets-list")) reconcileMeetsFromLocation();
    if (document.getElementById("divers-results")) reconcileDiversFromLocation();
  });
});
