// DiveTen — Admin Client
// Vanilla DOM manipulation without inline HTML or stored tokens.

const T = JSON.parse(document.getElementById("admin-text")?.textContent ?? "{}");

function fmt(template, vars) {
  return String(template ?? "").replace(/\{(\w+)\}/g, (match, key) =>
    key in vars ? String(vars[key]) : match,
  );
}

function formatMeetDates(startDate, endDate) {
  if (!startDate && !endDate) return T.noDate;
  if (startDate && (!endDate || startDate === endDate)) return startDate;
  if (!startDate && endDate) return endDate;
  return `${startDate}–${endDate}`;
}

function showNotice(message, isError = false) {
  const container = document.getElementById("notice-container");
  if (!container) return;
  container.textContent = "";

  const notice = document.createElement("div");
  notice.className = isError ? "notice notice-error" : "notice notice-success";
  notice.textContent = message;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "notice-close";
  closeBtn.textContent = "✕";
  closeBtn.setAttribute("aria-label", T.close);
  closeBtn.addEventListener("click", () => notice.remove());

  notice.appendChild(closeBtn);
  container.appendChild(notice);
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
    let msg = fmt(T.httpError, { status: res.status });
    try {
      const errJson = await res.json();
      if (errJson.error) msg = errJson.error;
    } catch {
      // no json error body
    }
    throw new Error(msg);
  }

  return res.json();
}

async function loadState() {
  const countEl = document.getElementById("candidates-count");
  const listEl = document.getElementById("candidates-list");
  const fromSelect = document.getElementById("from-club-select");
  const toSelect = document.getElementById("to-club-select");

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
          const card = document.createElement("div");
          card.className = "candidate-card";

          const header = document.createElement("div");
          header.className = "candidate-header";
          const scoreSpan = document.createElement("span");
          scoreSpan.className = "candidate-score";
          scoreSpan.textContent = fmt(T.similarity, { score: (c.score * 100).toFixed(1) });
          header.appendChild(scoreSpan);
          card.appendChild(header);

          const form = document.createElement("div");
          form.className = "candidate-choices";

          const optA = document.createElement("label");
          optA.className = "choice-option";
          const radioA = document.createElement("input");
          radioA.type = "radio";
          radioA.name = `keep-${c.id}`;
          radioA.value = c.aliasA.diverId;
          radioA.checked = true;
          const labelA = document.createElement("span");
          labelA.className = "choice-label";
          labelA.textContent = fmt(T.aliasLine, {
            name: c.aliasA.name,
            sex: c.aliasA.sex,
            clubs: c.aliasA.clubs.join(", ") || T.none,
          });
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
          labelB.textContent = fmt(T.aliasLine, {
            name: c.aliasB.name,
            sex: c.aliasB.sex,
            clubs: c.aliasB.clubs.join(", ") || T.none,
          });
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
              showNotice(err instanceof Error ? err.message : String(err), true);
              mergeBtn.disabled = false;
              rejectBtn.disabled = false;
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
              showNotice(err instanceof Error ? err.message : String(err), true);
              mergeBtn.disabled = false;
              rejectBtn.disabled = false;
            }
          });

          actions.appendChild(mergeBtn);
          actions.appendChild(rejectBtn);
          card.appendChild(actions);

          listEl.appendChild(card);
        }
      }
    }

    // 2. Render club selects
    if (fromSelect && toSelect) {
      fromSelect.textContent = "";
      toSelect.textContent = "";

      const defaultOpt1 = document.createElement("option");
      defaultOpt1.value = "";
      defaultOpt1.textContent = T.chooseSource;
      fromSelect.appendChild(defaultOpt1);

      const defaultOpt2 = document.createElement("option");
      defaultOpt2.value = "";
      defaultOpt2.textContent = T.chooseTarget;
      toSelect.appendChild(defaultOpt2);

      for (const club of state.clubs) {
        const opt1 = document.createElement("option");
        opt1.value = club.id;
        opt1.textContent = `${club.name} (${club.code})`;
        fromSelect.appendChild(opt1);

        const opt2 = document.createElement("option");
        opt2.value = club.id;
        opt2.textContent = `${club.name} (${club.code})`;
        toSelect.appendChild(opt2);
      }
    }
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

async function loadMeets() {
  const listEl = document.getElementById("meets-list");
  if (!listEl) return;

  try {
    const res = await fetch("/admin/api/meets", { credentials: "same-origin" });
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const data = await res.json();

    listEl.textContent = "";
    if (!data.meets || data.meets.length === 0) {
      const emptyMsg = document.createElement("p");
      emptyMsg.className = "empty-state";
      emptyMsg.textContent = T.noMeets;
      listEl.appendChild(emptyMsg);
      return;
    }

    const table = document.createElement("table");
    table.className = "meets-table";
    table.setAttribute("role", "table");

    const thead = document.createElement("thead");
    thead.setAttribute("role", "rowgroup");
    const trHead = document.createElement("tr");
    trHead.setAttribute("role", "row");
    for (const title of [
      T.colMeet,
      T.colSource,
      T.colDates,
      T.colEvents,
      T.colDives,
      T.colProblems,
      T.colStatus,
      T.colAction,
    ]) {
      const th = document.createElement("th");
      th.setAttribute("scope", "col");
      th.setAttribute("role", "columnheader");
      th.textContent = title;
      trHead.appendChild(th);
    }
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    tbody.setAttribute("role", "rowgroup");
    for (const m of data.meets) {
      const tr = document.createElement("tr");
      tr.setAttribute("role", "row");

      const tdMeet = document.createElement("td");
      tdMeet.className = "cell-primary";
      tdMeet.setAttribute("role", "cell");
      tdMeet.setAttribute("data-label", T.colMeet);
      const nameDiv = document.createElement("div");
      nameDiv.className = "meet-name";
      nameDiv.textContent = m.name;
      tdMeet.appendChild(nameDiv);
      if (m.venue) {
        const venueDiv = document.createElement("div");
        venueDiv.className = "meet-venue";
        venueDiv.textContent = m.venue;
        tdMeet.appendChild(venueDiv);
      }
      tr.appendChild(tdMeet);

      const tdSource = document.createElement("td");
      tdSource.setAttribute("role", "cell");
      tdSource.setAttribute("data-label", T.colSource);
      tdSource.textContent = m.source;
      tr.appendChild(tdSource);

      const tdDates = document.createElement("td");
      tdDates.setAttribute("role", "cell");
      tdDates.setAttribute("data-label", T.colDates);
      tdDates.textContent = formatMeetDates(m.startDate, m.endDate);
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
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = m.published ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";
      toggleBtn.textContent = m.published ? T.unpublish : T.publish;
      toggleBtn.addEventListener("click", async () => {
        toggleBtn.disabled = true;
        try {
          await postJson(`/admin/api/meets/${m.slug}/publish`, { published: !m.published });
          showNotice(m.published ? T.meetUnpublished : T.meetPublished);
          await loadMeets();
        } catch (err) {
          showNotice(err instanceof Error ? err.message : String(err), true);
          toggleBtn.disabled = false;
        }
      });
      tdAction.appendChild(toggleBtn);
      tr.appendChild(tdAction);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    listEl.appendChild(table);
  } catch (err) {
    listEl.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

async function searchDivers() {
  const input = document.getElementById("diver-search-input");
  const resultsContainer = document.getElementById("divers-results");
  if (!input || !resultsContainer) return;

  const query = input.value.trim();
  if (!query) {
    resultsContainer.textContent = "";
    return;
  }

  resultsContainer.textContent = T.searching;

  try {
    const res = await fetch(`/admin/api/divers?q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error(fmt(T.httpError, { status: res.status }));
    const data = await res.json();

    resultsContainer.textContent = "";
    if (data.divers.length === 0) {
      const p = document.createElement("p");
      p.className = "empty-state";
      p.textContent = T.noDivers;
      resultsContainer.appendChild(p);
      return;
    }

    const table = document.createElement("table");
    table.className = "divers-table";
    table.setAttribute("role", "table");

    const thead = document.createElement("thead");
    thead.setAttribute("role", "rowgroup");
    const trHead = document.createElement("tr");
    trHead.setAttribute("role", "row");
    for (const title of [T.colName, T.colSex, T.colStatus, T.colAction]) {
      const th = document.createElement("th");
      th.setAttribute("scope", "col");
      th.setAttribute("role", "columnheader");
      th.textContent = title;
      trHead.appendChild(th);
    }
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    tbody.setAttribute("role", "rowgroup");
    for (const d of data.divers) {
      const tr = document.createElement("tr");
      tr.setAttribute("role", "row");

      const tdName = document.createElement("td");
      tdName.className = "cell-primary";
      tdName.setAttribute("role", "cell");
      tdName.setAttribute("data-label", T.colName);
      tdName.textContent = d.displayName;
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
      if (!d.hidden) {
        const hideBtn = document.createElement("button");
        hideBtn.type = "button";
        hideBtn.className = "btn btn-secondary btn-sm";
        hideBtn.textContent = T.hide;

        hideBtn.addEventListener("click", () => {
          hideBtn.remove();

          const confirmSpan = document.createElement("span");
          confirmSpan.className = "confirm-group";

          const promptText = document.createElement("span");
          promptText.textContent = `${T.confirm} `;

          const yesBtn = document.createElement("button");
          yesBtn.type = "button";
          yesBtn.className = "btn btn-danger btn-sm";
          yesBtn.textContent = T.yesHide;
          yesBtn.addEventListener("click", async () => {
            yesBtn.disabled = true;
            try {
              await postJson(`/admin/api/divers/${d.id}/hide`, {});
              showNotice(fmt(T.diverHidden, { name: d.displayName }));
              await searchDivers();
            } catch (err) {
              showNotice(err instanceof Error ? err.message : String(err), true);
            }
          });

          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "btn btn-secondary btn-sm";
          cancelBtn.textContent = T.cancel;
          cancelBtn.addEventListener("click", () => {
            confirmSpan.remove();
            tdAction.appendChild(hideBtn);
          });

          confirmSpan.appendChild(promptText);
          confirmSpan.appendChild(yesBtn);
          confirmSpan.appendChild(cancelBtn);
          tdAction.appendChild(confirmSpan);
        });

        tdAction.appendChild(hideBtn);
      }
      tr.appendChild(tdAction);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    resultsContainer.appendChild(table);

    if (data.hasMore) {
      const moreMsg = document.createElement("p");
      moreMsg.className = "has-more-msg";
      moreMsg.textContent = T.tooMany;
      resultsContainer.appendChild(moreMsg);
    }
  } catch (err) {
    resultsContainer.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (document.getElementById("meets-list")) {
    loadMeets();
  }
  if (document.getElementById("candidates-list") || document.getElementById("merge-clubs-form")) {
    loadState();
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
  const clubForm = document.getElementById("merge-clubs-form");
  if (clubForm) {
    clubForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromSelect = document.getElementById("from-club-select");
      const toSelect = document.getElementById("to-club-select");
      const fromClubId = fromSelect ? fromSelect.value : "";
      const toClubId = toSelect ? toSelect.value : "";

      if (!fromClubId || !toClubId) {
        showNotice(T.pickTwo, true);
        return;
      }
      if (fromClubId === toClubId) {
        showNotice(T.sameClub, true);
        return;
      }

      const submitBtn = document.getElementById("merge-clubs-button");
      if (submitBtn) submitBtn.disabled = true;

      try {
        await postJson("/admin/api/clubs/merge", { fromClubId, toClubId });
        showNotice(T.clubsMerged);
        await loadState();
      } catch (err) {
        showNotice(err instanceof Error ? err.message : String(err), true);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  const searchBtn = document.getElementById("diver-search-button");
  if (searchBtn) {
    searchBtn.addEventListener("click", searchDivers);
  }

  const searchInput = document.getElementById("diver-search-input");
  if (searchInput) {
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        searchDivers();
      }
    });
  }
});
