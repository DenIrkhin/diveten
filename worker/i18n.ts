export type Lang = "fr" | "en";

export function resolveLang(request: Request): { lang: Lang; setCookie: string | null } {
  const url = new URL(request.url);
  const queryLang = url.searchParams.get("lang");
  if (queryLang === "fr" || queryLang === "en") {
    const secure = url.protocol === "https:" ? "; Secure" : "";
    return {
      lang: queryLang,
      setCookie: `lang=${queryLang}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`,
    };
  }

  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = cookieHeader.match(/(?:^|;\s*)lang=(fr|en)(?:;|$)/);
  if (match) {
    return { lang: match[1] as Lang, setCookie: null };
  }

  return { lang: "fr", setCookie: null };
}

export function langSwitchHref(url: URL, lang: Lang): string {
  const next = new URL(url.href);
  next.searchParams.set("lang", lang);
  return `${next.pathname}${next.search}`;
}

export function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
}

export type AdminKey =
  | "subtitle"
  | "language"
  | "meetsTitle"
  | "meetsDesc"
  | "loading"
  | "colMeet"
  | "colSource"
  | "colDates"
  | "colEvents"
  | "colDives"
  | "colProblems"
  | "colStatus"
  | "colAction"
  | "colName"
  | "colSex"
  | "published"
  | "unpublished"
  | "publish"
  | "unpublish"
  | "meetPublished"
  | "meetUnpublished"
  | "noMeets"
  | "noDate"
  | "candidatesTitle"
  | "candidatesLoading"
  | "noCandidates"
  | "similarity"
  | "aliasLine"
  | "none"
  | "merge"
  | "merged"
  | "reject"
  | "rejected"
  | "clubsTitle"
  | "clubsDesc"
  | "fromClub"
  | "toClub"
  | "chooseSource"
  | "chooseTarget"
  | "mergeClubs"
  | "pickTwo"
  | "sameClub"
  | "clubsMerged"
  | "diversTitle"
  | "diversDesc"
  | "searchLabel"
  | "searchPlaceholder"
  | "search"
  | "searching"
  | "noDivers"
  | "hidden"
  | "visible"
  | "hide"
  | "confirm"
  | "yesHide"
  | "cancel"
  | "diverHidden"
  | "tooMany"
  | "httpError"
  | "close";

export const ADMIN_TEXT: Record<Lang, Record<AdminKey, string>> = {
  fr: {
    subtitle: "Compétitions publiées, correspondances, clubs et plongeurs masqués",
    language: "Langue",
    meetsTitle: "Compétitions",
    meetsDesc: "Seules les compétitions publiées apparaissent dans l'application.",
    loading: "Chargement…",
    colMeet: "Compétition",
    colSource: "Source",
    colDates: "Dates",
    colEvents: "Épreuves",
    colDives: "Plongeons",
    colProblems: "Problèmes",
    colStatus: "Statut",
    colAction: "Action",
    colName: "Nom",
    colSex: "Sexe",
    published: "Publiée",
    unpublished: "Non publiée",
    publish: "Publier",
    unpublish: "Retirer",
    meetPublished: "Compétition publiée.",
    meetUnpublished: "Compétition retirée.",
    noMeets: "Aucune compétition stockée.",
    noDate: "Sans date",
    candidatesTitle: "Candidats à la fusion",
    candidatesLoading: "Chargement des candidats...",
    noCandidates: "Aucun candidat en attente de révision.",
    similarity: "Score de similarité : {score}%",
    aliasLine: "{name} ({sex}, Clubs: {clubs})",
    none: "Aucun",
    merge: "Fusionner",
    merged: "Candidat fusionné avec succès.",
    reject: "Rejeter",
    rejected: "Candidat rejeté.",
    clubsTitle: "Fusionner deux clubs",
    clubsDesc:
      "Transfère tous les alias et plongeurs du club source vers le club cible. Les nouvelles correspondances seront recalculées lors de la prochaine ingestion nocturne.",
    fromClub: "Club source (à supprimer) :",
    toClub: "Club cible (à conserver) :",
    chooseSource: "-- Choisir le club source --",
    chooseTarget: "-- Choisir le club cible --",
    mergeClubs: "Fusionner les clubs",
    pickTwo: "Veuillez sélectionner deux clubs distincts.",
    sameClub: "Le club source et le club cible doivent être différents.",
    clubsMerged:
      "Clubs fusionnés avec succès. Les nouvelles correspondances seront calculées au prochain passage.",
    diversTitle: "Recherche et masquage de plongeurs",
    diversDesc:
      "Rechercher un plongeur par nom ou identifiant exact. Un plongeur masqué est exclu de toute diffusion publique.",
    searchLabel: "Rechercher un plongeur :",
    searchPlaceholder: "Nom ou ID exact...",
    search: "Rechercher",
    searching: "Recherche en cours...",
    noDivers: "Aucun plongeur trouvé.",
    hidden: "Masqué",
    visible: "Visible",
    hide: "Masquer",
    confirm: "Confirmer ?",
    yesHide: "Oui, masquer",
    cancel: "Annuler",
    diverHidden: "Le plongeur {name} est maintenant masqué.",
    tooMany: "Plus de 50 résultats. Veuillez affiner votre recherche.",
    httpError: "Erreur HTTP {status}",
    close: "Fermer",
  },
  en: {
    subtitle: "Published meets, name matches, clubs and hidden divers",
    language: "Language",
    meetsTitle: "Meets",
    meetsDesc: "Only published meets appear in the app.",
    loading: "Loading…",
    colMeet: "Meet",
    colSource: "Source",
    colDates: "Dates",
    colEvents: "Events",
    colDives: "Dives",
    colProblems: "Problems",
    colStatus: "Status",
    colAction: "Action",
    colName: "Name",
    colSex: "Sex",
    published: "Published",
    unpublished: "Unpublished",
    publish: "Publish",
    unpublish: "Unpublish",
    meetPublished: "Meet published.",
    meetUnpublished: "Meet unpublished.",
    noMeets: "No stored meets.",
    noDate: "No date",
    candidatesTitle: "Merge candidates",
    candidatesLoading: "Loading candidates...",
    noCandidates: "No candidates waiting for review.",
    similarity: "Similarity score: {score}%",
    aliasLine: "{name} ({sex}, clubs: {clubs})",
    none: "None",
    merge: "Merge",
    merged: "Candidate merged.",
    reject: "Reject",
    rejected: "Candidate rejected.",
    clubsTitle: "Merge two clubs",
    clubsDesc:
      "Moves every alias and diver from the source club to the target club. New matches are computed during the next nightly ingest.",
    fromClub: "Source club (removed):",
    toClub: "Target club (kept):",
    chooseSource: "-- Choose the source club --",
    chooseTarget: "-- Choose the target club --",
    mergeClubs: "Merge clubs",
    pickTwo: "Select two different clubs.",
    sameClub: "The source and target clubs must differ.",
    clubsMerged: "Clubs merged. New matches are computed on the next run.",
    diversTitle: "Find and hide divers",
    diversDesc:
      "Search a diver by name or exact ID. A hidden diver is left out of everything the app shows.",
    searchLabel: "Search for a diver:",
    searchPlaceholder: "Name or exact ID...",
    search: "Search",
    searching: "Searching...",
    noDivers: "No diver found.",
    hidden: "Hidden",
    visible: "Visible",
    hide: "Hide",
    confirm: "Confirm?",
    yesHide: "Yes, hide",
    cancel: "Cancel",
    diverHidden: "{name} is now hidden.",
    tooMany: "More than 50 results. Narrow your search.",
    httpError: "HTTP error {status}",
    close: "Close",
  },
};
