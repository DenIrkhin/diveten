export const CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function renderAdminPage(): Response {
  const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>DiveTen — Admin</title>
  <link rel="stylesheet" href="/admin.css">
</head>
<body>
  <div class="admin-shell">
    <header class="admin-header">
      <h1>DiveTen — Admin</h1>
      <p class="admin-sub">Gestion des correspondances, des clubs et des plongeurs masqués</p>
    </header>

    <main id="app" class="admin-main">
      <div id="notice-container" class="admin-notice-container" role="status" aria-live="polite"></div>

      <section class="admin-card" id="candidates-section">
        <h2>Candidats à la fusion (<span id="candidates-count">0</span>)</h2>
        <div id="candidates-list" class="candidates-list">
          <p class="loading-state">Chargement des candidats...</p>
        </div>
      </section>

      <section class="admin-card" id="clubs-section">
        <h2>Fusionner deux clubs</h2>
        <p class="section-desc">Transfère tous les alias et plongeurs du club source vers le club cible. Les nouvelles correspondances seront recalculées lors de la prochaine ingestion nocturne.</p>
        <form id="merge-clubs-form" class="merge-form">
          <div class="form-row">
            <label for="from-club-select">Club source (à supprimer) :</label>
            <select id="from-club-select" required></select>
          </div>
          <div class="form-row">
            <label for="to-club-select">Club cible (à conserver) :</label>
            <select id="to-club-select" required></select>
          </div>
          <button type="submit" id="merge-clubs-button" class="btn btn-primary">Fusionner les clubs</button>
        </form>
      </section>

      <section class="admin-card" id="divers-section">
        <h2>Recherche et masquage de plongeurs</h2>
        <p class="section-desc">Rechercher un plongeur par nom ou identifiant exact. Un plongeur masqué est exclu de toute diffusion publique.</p>
        <div class="search-row">
          <label for="diver-search-input" class="sr-only">Rechercher un plongeur :</label>
          <input type="search" id="diver-search-input" placeholder="Nom ou ID exact..." autocomplete="off">
          <button type="button" id="diver-search-button" class="btn">Rechercher</button>
        </div>
        <div id="divers-results" class="divers-results"></div>
      </section>
    </main>
  </div>
  <script src="/admin.js" type="module"></script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      "content-security-policy": CSP_HEADER,
    },
  });
}
