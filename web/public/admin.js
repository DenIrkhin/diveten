// DiveTen — Admin Client
// Vanilla DOM manipulation without inline HTML or stored tokens.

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
  closeBtn.setAttribute("aria-label", "Fermer");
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
    let msg = `Erreur HTTP ${res.status}`;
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
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const state = await res.json();

    // 1. Render candidates
    if (countEl) countEl.textContent = String(state.candidates.length);
    if (listEl) {
      listEl.textContent = "";
      if (state.candidates.length === 0) {
        const emptyMsg = document.createElement("p");
        emptyMsg.className = "empty-state";
        emptyMsg.textContent = "Aucun candidat en attente de révision.";
        listEl.appendChild(emptyMsg);
      } else {
        for (const c of state.candidates) {
          const card = document.createElement("div");
          card.className = "candidate-card";

          const header = document.createElement("div");
          header.className = "candidate-header";
          const scoreSpan = document.createElement("span");
          scoreSpan.className = "candidate-score";
          scoreSpan.textContent = `Score de similarité : ${(c.score * 100).toFixed(1)}%`;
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
          labelA.textContent = `${c.aliasA.name} (${c.aliasA.sex}, Clubs: ${c.aliasA.clubs.join(", ") || "Aucun"})`;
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
          labelB.textContent = `${c.aliasB.name} (${c.aliasB.sex}, Clubs: ${c.aliasB.clubs.join(", ") || "Aucun"})`;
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
          mergeBtn.textContent = "Fusionner";
          mergeBtn.addEventListener("click", async () => {
            mergeBtn.disabled = true;
            rejectBtn.disabled = true;
            try {
              const keepDiverId = radioA.checked ? c.aliasA.diverId : c.aliasB.diverId;
              await postJson(`/admin/api/candidates/${c.id}/merge`, { keepDiverId });
              showNotice("Candidat fusionné avec succès.");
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
          rejectBtn.textContent = "Rejeter";
          rejectBtn.addEventListener("click", async () => {
            mergeBtn.disabled = true;
            rejectBtn.disabled = true;
            try {
              await postJson(`/admin/api/candidates/${c.id}/reject`, {});
              showNotice("Candidat rejeté.");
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
      defaultOpt1.textContent = "-- Choisir le club source --";
      fromSelect.appendChild(defaultOpt1);

      const defaultOpt2 = document.createElement("option");
      defaultOpt2.value = "";
      defaultOpt2.textContent = "-- Choisir le club cible --";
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

async function searchDivers() {
  const input = document.getElementById("diver-search-input");
  const resultsContainer = document.getElementById("divers-results");
  if (!input || !resultsContainer) return;

  const query = input.value.trim();
  if (!query) {
    resultsContainer.textContent = "";
    return;
  }

  resultsContainer.textContent = "Recherche en cours...";

  try {
    const res = await fetch(`/admin/api/divers?q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    resultsContainer.textContent = "";
    if (data.divers.length === 0) {
      const p = document.createElement("p");
      p.className = "empty-state";
      p.textContent = "Aucun plongeur trouvé.";
      resultsContainer.appendChild(p);
      return;
    }

    const table = document.createElement("table");
    table.className = "divers-table";

    const thead = document.createElement("thead");
    const trHead = document.createElement("tr");
    for (const title of ["Nom", "Sexe", "Statut", "Action"]) {
      const th = document.createElement("th");
      th.textContent = title;
      trHead.appendChild(th);
    }
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const d of data.divers) {
      const tr = document.createElement("tr");

      const tdName = document.createElement("td");
      tdName.textContent = d.displayName;
      tr.appendChild(tdName);

      const tdSex = document.createElement("td");
      tdSex.textContent = d.sex;
      tr.appendChild(tdSex);

      const tdStatus = document.createElement("td");
      if (d.hidden) {
        const badge = document.createElement("span");
        badge.className = "badge badge-hidden";
        badge.textContent = "Masqué";
        tdStatus.appendChild(badge);
      } else {
        tdStatus.textContent = "Visible";
      }
      tr.appendChild(tdStatus);

      const tdAction = document.createElement("td");
      if (!d.hidden) {
        const hideBtn = document.createElement("button");
        hideBtn.type = "button";
        hideBtn.className = "btn btn-secondary btn-sm";
        hideBtn.textContent = "Masquer";

        hideBtn.addEventListener("click", () => {
          hideBtn.remove();

          const confirmSpan = document.createElement("span");
          confirmSpan.className = "confirm-group";

          const promptText = document.createElement("span");
          promptText.textContent = "Confirmer ? ";

          const yesBtn = document.createElement("button");
          yesBtn.type = "button";
          yesBtn.className = "btn btn-danger btn-sm";
          yesBtn.textContent = "Oui, masquer";
          yesBtn.addEventListener("click", async () => {
            yesBtn.disabled = true;
            try {
              await postJson(`/admin/api/divers/${d.id}/hide`, {});
              showNotice(`Le plongeur ${d.displayName} est maintenant masqué.`);
              await searchDivers();
            } catch (err) {
              showNotice(err instanceof Error ? err.message : String(err), true);
            }
          });

          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "btn btn-secondary btn-sm";
          cancelBtn.textContent = "Annuler";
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
      moreMsg.textContent = "Plus de 50 résultats. Veuillez affiner votre recherche.";
      resultsContainer.appendChild(moreMsg);
    }
  } catch (err) {
    resultsContainer.textContent = "";
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  loadState();

  const clubForm = document.getElementById("merge-clubs-form");
  if (clubForm) {
    clubForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromSelect = document.getElementById("from-club-select");
      const toSelect = document.getElementById("to-club-select");
      const fromClubId = fromSelect ? fromSelect.value : "";
      const toClubId = toSelect ? toSelect.value : "";

      if (!fromClubId || !toClubId) {
        showNotice("Veuillez sélectionner deux clubs distincts.", true);
        return;
      }
      if (fromClubId === toClubId) {
        showNotice("Le club source et le club cible doivent être différents.", true);
        return;
      }

      const submitBtn = document.getElementById("merge-clubs-button");
      if (submitBtn) submitBtn.disabled = true;

      try {
        await postJson("/admin/api/clubs/merge", { fromClubId, toClubId });
        showNotice(
          "Clubs fusionnés avec succès. Les nouvelles correspondances seront calculées au prochain passage.",
        );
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
