import type { EventTable } from "./db.ts";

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
  return next.href;
}

export function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
}

export type AdminKey =
  | "navMeets"
  | "navMatches"
  | "navClubs"
  | "navDivers"
  | "navigation"
  | "menu"
  | "viewResults"
  | "skipContent"
  | "openMenu"
  | "closeMenu"
  | "signOut"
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
  | "close"
  | "collapseRail"
  | "expandRail"
  | "meetsSearchLabel"
  | "meetsSearchPlaceholder"
  | "meetsResultCount"
  | "noMatchingMeets"
  | "sortBy"
  | "sortAscending"
  | "sortDescending";

export const ADMIN_TEXT: Record<Lang, Record<AdminKey, string>> = {
  fr: {
    navMeets: "Compétitions",
    navMatches: "Doublons",
    navClubs: "Clubs",
    navDivers: "Plongeurs",
    navigation: "Navigation de l’administration",
    menu: "Menu d’administration",
    viewResults: "Voir les résultats",
    skipContent: "Aller au contenu",
    openMenu: "Ouvrir le menu",
    closeMenu: "Fermer le menu",
    signOut: "Se déconnecter",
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
    collapseRail: "Réduire la barre latérale",
    expandRail: "Développer la barre latérale",
    meetsSearchLabel: "Rechercher des compétitions",
    meetsSearchPlaceholder: "Nom, lieu, source ou dates…",
    meetsResultCount: "{count} sur {total}",
    noMatchingMeets: "Aucune compétition ne correspond à la recherche.",
    sortBy: "Trier par",
    sortAscending: "Croissant",
    sortDescending: "Décroissant",
  },
  en: {
    navMeets: "Meets",
    navMatches: "Duplicates",
    navClubs: "Clubs",
    navDivers: "Divers",
    navigation: "Admin navigation",
    menu: "Admin menu",
    viewResults: "View results",
    skipContent: "Skip to content",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    signOut: "Sign out",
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
    collapseRail: "Collapse sidebar",
    expandRail: "Expand sidebar",
    meetsSearchLabel: "Search meets",
    meetsSearchPlaceholder: "Name, venue, source, or dates…",
    meetsResultCount: "{count} of {total}",
    noMatchingMeets: "No meets match your search.",
    sortBy: "Sort by",
    sortAscending: "Ascending",
    sortDescending: "Descending",
  },
};

export type AppKey =
  | "navMeets"
  | "navClubs"
  | "navAthletes"
  | "language"
  | "skipToContent"
  | "navigation"
  | "collapseRail"
  | "expandRail"
  | "breadcrumbs"
  | "noMeets"
  | "noMeetsFound"
  | "noClubs"
  | "noAthletes"
  | "noDate"
  | "originalPdf"
  | "colRank"
  | "colAthlete"
  | "colClub"
  | "colTotal"
  | "colMeet"
  | "colDates"
  | "colEvents"
  | "colAthletes"
  | "colMeets"
  | "colName"
  | "colCode"
  | "sortBy"
  | "sortDirection"
  | "sortAsc"
  | "sortDesc"
  | "applySort"
  | "clearSearch"
  | "searchPlaceholder"
  | "filterAll"
  | "filterGirls"
  | "filterBoys"
  | "filterMixed"
  | "filterEvents"
  | "noEventsMatching"
  | "exhibition"
  | "exhibitionTitle"
  | "visitor"
  | "visitorTitle"
  | "colTeam"
  | "colDiver"
  | "colRound"
  | "colDive"
  | "colDd"
  | "colScores"
  | "colPenalty"
  | "colPoints"
  | "colRunning"
  | "colRankAfter"
  | "notPerformed"
  | "carried"
  | "droppedNote"
  | "finalRank"
  | "searchLabel"
  | "search"
  | "searchHint"
  | "tooMany"
  | "clubs"
  | "results"
  | "clubAthletes"
  | "clubMeets"
  | "latestMeet"
  | "meetCountSingle"
  | "meetCountPlural"
  | "scoreRound"
  | "scoreDd"
  | "scorePenalty"
  | "scorePoints"
  | "scoreTotal"
  | "scoreRank"
  | "privacyNotice"
  | "privacyNoticeSettings"
  | "metaDescription"
  | "following"
  | "follow"
  | "unfollow"
  | "navSettings"
  | "followedDivers"
  | "noFollowed"
  | "offline"
  | "offlineNote"
  | "dataSources"
  | "privacy"
  | "notFound"
  | "navCalendar"
  | "calendarSeason"
  | "calendarSourceLink"
  | "calendarUpcoming"
  | "calendarPast"
  | "calendarDateTba"
  | "calendarEmpty"
  | "calendarNoUpcoming"
  | "calendarSectionProvincial"
  | "calendarSectionOther"
  | "calendarSectionRegional"
  | "calendarSportity"
  | "calendarLinkInvitation"
  | "calendarLinkRegistration";

export const APP_TEXT: Record<Lang, Record<AppKey, string>> = {
  fr: {
    navMeets: "Compétitions",
    navClubs: "Clubs",
    navAthletes: "Athlètes",
    language: "Langue",
    skipToContent: "Passer au contenu",
    navigation: "Navigation",
    collapseRail: "Réduire le panneau",
    expandRail: "Développer le panneau",
    breadcrumbs: "Fil d'Ariane",
    noMeets: "Aucune compétition publiée.",
    noMeetsFound: "Aucune compétition trouvée.",
    noClubs: "Aucun club trouvé.",
    noAthletes: "Aucun athlète trouvé.",
    noDate: "Date inconnue",
    originalPdf: "Résultats originaux (PDF)",
    colRank: "Rang",
    colAthlete: "Athlète",
    colClub: "Club",
    colTotal: "Total",
    colMeet: "Compétition",
    colDates: "Dates",
    colEvents: "Épreuves",
    colAthletes: "Athlètes",
    colMeets: "Compétitions",
    colName: "Nom",
    colCode: "Code",
    sortBy: "Trier par",
    sortDirection: "Ordre",
    sortAsc: "Croissant",
    sortDesc: "Décroissant",
    applySort: "Appliquer",
    clearSearch: "Effacer la recherche",
    searchPlaceholder: "Rechercher…",
    filterAll: "Toutes",
    filterGirls: "Filles",
    filterBoys: "Garçons",
    filterMixed: "Mixte",
    filterEvents: "Filtrer les épreuves",
    noEventsMatching: "Aucune épreuve ne correspond à ce filtre.",
    exhibition: "HC",
    exhibitionTitle: "Hors concours",
    visitor: "V",
    visitorTitle: "Visiteur",
    colTeam: "Équipe",
    colDiver: "Plongeur",
    colRound: "#",
    colDive: "Plongeon",
    colDd: "DD",
    colScores: "Notes des juges",
    colPenalty: "Pénalité",
    colPoints: "Points",
    colRunning: "Cumul",
    colRankAfter: "Rang",
    notPerformed: "Non exécuté",
    carried: "Points reportés : {points}",
    droppedNote: "Les notes barrées ne comptent pas.",
    finalRank: "Rang final : {rank}",
    searchLabel: "Nom de l'athlète",
    search: "Rechercher",
    searchHint: "Au moins 2 lettres.",
    tooMany: "Plus de 50 résultats; précisez la recherche.",
    clubs: "Club(s)",
    results: "Résultats",
    clubAthletes: "Athlètes",
    clubMeets: "Compétitions",
    latestMeet: "Dernière compétition",
    meetCountSingle: "1 compétition",
    meetCountPlural: "{count} compétitions",
    scoreRound: "Tour",
    scoreDd: "DD",
    scorePenalty: "Pén.",
    scorePoints: "Points",
    scoreTotal: "Cumul",
    scoreRank: "Rang",
    privacyNotice: "Pour masquer ce profil, demandez à la personne qui vous a invité.",
    privacyNoticeSettings: "Pour masquer un profil, demandez à la personne qui vous a invité.",
    metaDescription: "Résultats de plongeon : compétitions, épreuves, plongeons et athlètes.",
    following: "Suivis",
    follow: "Suivre",
    unfollow: "Ne plus suivre",
    navSettings: "Réglages",
    followedDivers: "Plongeurs suivis",
    noFollowed:
      "Aucun plongeur suivi pour l'instant. Cherchez un athlète et touchez Suivre sur sa fiche.",
    offline: "Hors ligne",
    offlineNote:
      "Les pages que vous ouvrez sont gardées sur cet appareil pour les consulter hors ligne.",
    dataSources: "Sources des données",
    privacy: "Confidentialité",
    notFound: "Page introuvable.",
    navCalendar: "Calendrier",
    calendarSeason: "Saison {season}",
    calendarSourceLink: "Page de Plongeon Québec",
    calendarUpcoming: "À venir",
    calendarPast: "Déjà tenues",
    calendarDateTba: "Date à venir",
    calendarEmpty: "Le calendrier de la saison n'est pas encore chargé.",
    calendarNoUpcoming: "Aucune compétition à venir.",
    calendarSectionProvincial: "Provincial",
    calendarSectionOther: "Autre",
    calendarSectionRegional: "Régional",
    calendarSportity: "Code Sportity : {code}",
    calendarLinkInvitation: "Invitation",
    calendarLinkRegistration: "Formulaire d'inscription",
  },
  en: {
    navMeets: "Meets",
    navClubs: "Clubs",
    navAthletes: "Athletes",
    language: "Language",
    skipToContent: "Skip to content",
    navigation: "Navigation",
    collapseRail: "Collapse sidebar",
    expandRail: "Expand sidebar",
    breadcrumbs: "Breadcrumbs",
    noMeets: "No published meets.",
    noMeetsFound: "No meets found.",
    noClubs: "No clubs found.",
    noAthletes: "No athlete found.",
    noDate: "Date unknown",
    originalPdf: "Original results (PDF)",
    colRank: "Rank",
    colAthlete: "Athlete",
    colClub: "Club",
    colTotal: "Total",
    colMeet: "Meet",
    colDates: "Dates",
    colEvents: "Events",
    colAthletes: "Athletes",
    colMeets: "Meets",
    colName: "Name",
    colCode: "Code",
    sortBy: "Sort by",
    sortDirection: "Direction",
    sortAsc: "Ascending",
    sortDesc: "Descending",
    applySort: "Apply",
    clearSearch: "Clear search",
    searchPlaceholder: "Search…",
    filterAll: "All",
    filterGirls: "Girls",
    filterBoys: "Boys",
    filterMixed: "Mixed",
    filterEvents: "Filter events",
    noEventsMatching: "No events match this filter.",
    exhibition: "EX",
    exhibitionTitle: "Exhibition",
    visitor: "V",
    visitorTitle: "Visitor",
    colTeam: "Team",
    colDiver: "Diver",
    colRound: "#",
    colDive: "Dive",
    colDd: "DD",
    colScores: "Judges' scores",
    colPenalty: "Penalty",
    colPoints: "Points",
    colRunning: "Running total",
    colRankAfter: "Rank",
    notPerformed: "Not performed",
    carried: "Carried points: {points}",
    droppedNote: "Struck-through scores do not count.",
    finalRank: "Final rank: {rank}",
    searchLabel: "Athlete name",
    search: "Search",
    searchHint: "At least 2 letters.",
    tooMany: "More than 50 results; narrow the search.",
    clubs: "Club(s)",
    results: "Results",
    clubAthletes: "Athletes",
    clubMeets: "Meets",
    latestMeet: "Latest meet",
    meetCountSingle: "1 meet",
    meetCountPlural: "{count} meets",
    scoreRound: "Round",
    scoreDd: "DD",
    scorePenalty: "Pen.",
    scorePoints: "Points",
    scoreTotal: "Total",
    scoreRank: "Rank",
    privacyNotice: "To hide this profile, ask the person who invited you.",
    privacyNoticeSettings: "To hide a profile, ask the person who invited you.",
    metaDescription: "Diving results: meets, events, dives and athletes.",
    following: "Following",
    follow: "Follow",
    unfollow: "Unfollow",
    navSettings: "Settings",
    followedDivers: "Followed divers",
    noFollowed: "You don't follow any divers yet. Find an athlete and tap Follow on their page.",
    offline: "Offline",
    offlineNote: "Pages you open are kept on this device so you can read them offline.",
    dataSources: "Data sources",
    privacy: "Privacy",
    notFound: "Page not found.",
    navCalendar: "Calendar",
    calendarSeason: "{season} season",
    calendarSourceLink: "Plongeon Québec page",
    calendarUpcoming: "Upcoming",
    calendarPast: "Past",
    calendarDateTba: "Date TBA",
    calendarEmpty: "The season calendar is not loaded yet.",
    calendarNoUpcoming: "No upcoming meets.",
    calendarSectionProvincial: "Provincial",
    calendarSectionOther: "Other",
    calendarSectionRegional: "Regional",
    calendarSportity: "Sportity code: {code}",
    calendarLinkInvitation: "Invitation",
    calendarLinkRegistration: "Registration form",
  },
};

const SEX_PREFIXES: Array<{ re: RegExp; fr: string; en: string }> = [
  { re: /^(?:filles|girls)\b/i, fr: "Filles", en: "Girls" },
  { re: /^(?:garçons|garcons|boys)\b/i, fr: "Garçons", en: "Boys" },
  { re: /^(?:femmes|womens|women)\b/i, fr: "Femmes", en: "Women" },
  { re: /^(?:hommes|mens|men)\b/i, fr: "Hommes", en: "Men" },
  { re: /^(?:mixte|mixed)\b/i, fr: "Mixte", en: "Mixed" },
  { re: /^gender\s+inclusive\b/i, fr: "Inclusif", en: "Gender inclusive" },
];

const SEX_FALLBACK: Record<"F" | "M" | "X", { fr: string; en: string }> = {
  F: { fr: "Femmes", en: "Women" },
  M: { fr: "Hommes", en: "Men" },
  X: { fr: "Mixte", en: "Mixed" },
};

const ROUND_LABELS: Record<NonNullable<EventTable["round"]>, { fr: string; en: string }> = {
  prelim: { fr: "Préliminaires", en: "Prelims" },
  semi: { fr: "Demi-finale", en: "Semifinal" },
  final: { fr: "Finale", en: "Final" },
  repechage: { fr: "Repêchage", en: "Repechage" },
};

export function roundLabel(round: EventTable["round"], lang: Lang): string | null {
  if (!round) return null;
  return ROUND_LABELS[round]?.[lang] ?? null;
}

export function boardLabel(apparatus: EventTable["apparatus"], lang: Lang): string {
  switch (apparatus) {
    case "1m":
      return "1 m";
    case "3m":
      return "3 m";
    case "platform":
      return lang === "fr" ? "Plate-forme" : "Platform";
    case "synchro_3m":
      return "Synchro 3 m";
    case "synchro_10m":
      return "Synchro 10 m";
    case "team":
      return lang === "fr" ? "Équipe" : "Team";
    case "handstand":
      return lang === "fr" ? "Équilibre" : "Handstand";
    case "high_diving":
      return lang === "fr" ? "Haut vol" : "High diving";
    case "rip":
      return lang === "fr" ? "Concours de rip" : "Rip contest";
    case null:
      return lang === "fr" ? "Autres" : "Other";
  }
}

export function eventLabel(
  e: {
    title: string;
    sex: "F" | "M" | "X" | null;
    age_group: string;
    apparatus: EventTable["apparatus"];
    round: EventTable["round"];
  },
  lang: Lang,
): string {
  if (e.apparatus === null) return e.title;

  const trimmedTitle = e.title.trimStart();
  let sexWord = "";
  for (const entry of SEX_PREFIXES) {
    if (entry.re.test(trimmedTitle)) {
      sexWord = entry[lang];
      break;
    }
  }
  if (!sexWord && e.sex !== null) {
    sexWord = SEX_FALLBACK[e.sex][lang];
  }
  // A team, the handstand event and high diving print no round. Another event without a round
  // gets a composed label only when its sex is known; otherwise the booklet title stays.
  const roundless =
    e.apparatus === "team" || e.apparatus === "handstand" || e.apparatus === "high_diving";
  if (e.round === null && !roundless && !sexWord) return e.title;

  const ageGroup = e.age_group
    .replace(/\s*-\s*Groupe?\b/i, "")
    .replace(/\b(?:Other|Autre)\b/gi, lang === "fr" ? "Autre" : "Other")
    .replace(/\s+/g, " ")
    .trim();

  const board = boardLabel(e.apparatus, lang);
  const roundWord = e.round === null ? "" : ROUND_LABELS[e.round][lang];

  // French puts the sex after the noun: `Équipe mixte`, `Mixed Team`.
  if (e.apparatus === "team" && lang === "fr") {
    return [board, sexWord.toLowerCase(), ageGroup, roundWord].filter(Boolean).join(" ");
  }
  return [sexWord, ageGroup, board, roundWord].filter(Boolean).join(" ");
}

function parseUtcDate(s: string): Date | null {
  if (!s || typeof s !== "string") return null;
  const d = new Date(s.includes("T") ? s : `${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDateRange(start: string | null, end: string | null, lang: Lang): string {
  if (!start && !end) return APP_TEXT[lang].noDate;
  const startDate = start ? parseUtcDate(start) : null;
  const endDate = end ? parseUtcDate(end) : null;
  if (start && !startDate) return APP_TEXT[lang].noDate;
  if (end && !endDate) return APP_TEXT[lang].noDate;
  if (startDate && endDate && startDate.getTime() > endDate.getTime()) {
    return APP_TEXT[lang].noDate;
  }

  const formatter = new Intl.DateTimeFormat(lang === "fr" ? "fr-CA" : "en-CA", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  if (startDate && (!endDate || startDate.getTime() === endDate.getTime())) {
    return formatter.format(startDate);
  }
  if (!startDate && endDate) {
    return formatter.format(endDate);
  }
  if (startDate && endDate) {
    return formatter.formatRange(startDate, endDate);
  }
  return APP_TEXT[lang].noDate;
}
