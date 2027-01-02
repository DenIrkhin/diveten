import type { Province } from "../src/domain/province.ts";
import { fromOtherSite } from "./admin/auth.ts";
import type { EventTable } from "./db.ts";

export type Lang = "fr" | "en";

export function resolveLang(request: Request): { lang: Lang; setCookie: string | null } {
  const url = new URL(request.url);
  const queryLang = url.searchParams.get("lang");
  if (!fromOtherSite(request) && (queryLang === "fr" || queryLang === "en")) {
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
  | "colChecks"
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
  | "candidatesShown"
  | "heldTitle"
  | "heldDesc"
  | "candidatesLoading"
  | "noCandidates"
  | "similarity"
  | "aliasLine"
  | "latestMeetLine"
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
  | "conflictCandidateMerged"
  | "conflictCandidateRejected"
  | "conflictDiversShareEntry"
  | "conflictUndoLaterMerge"
  | "conflictUndoKeptGone"
  | "conflictClubUndoLaterMerge"
  | "conflictClubUndoRowsChanged"
  | "conflictChanged"
  | "conflictNotSaved"
  | "close"
  | "collapseRail"
  | "expandRail"
  | "meetsSearchLabel"
  | "meetsSearchPlaceholder"
  | "meetsResultCount"
  | "noMatchingMeets"
  | "colSelect"
  | "meetsSelectRow"
  | "meetsSelectAllShown"
  | "meetsStatusFilterLabel"
  | "meetsStatusAll"
  | "meetsSeasonFilterLabel"
  | "meetsSeasonAll"
  | "meetsSeasonNone"
  | "meetsChecksLabel"
  | "meetsChecksAll"
  | "meetsChecksFilterClean"
  | "meetsChecksFilterReview"
  | "meetsFiltersToggle"
  | "meetsFiltersToggleCount"
  | "meetsChecksClean"
  | "meetsChecksReviewSingle"
  | "meetsChecksReviewPlural"
  | "checkEmptyEventsSingle"
  | "checkEmptyEventsPlural"
  | "checkStandingsOnlySingle"
  | "checkStandingsOnlyPlural"
  | "checkTotalMismatchSingle"
  | "checkTotalMismatchPlural"
  | "checkNoClubSingle"
  | "checkNoClubPlural"
  | "checkNoStartDate"
  | "checkVenueIsName"
  | "checkNameNoCommaSingle"
  | "checkNameNoCommaPlural"
  | "checkDiverTwoClubsSingle"
  | "checkDiverTwoClubsPlural"
  | "checkClubOnlyHereSingle"
  | "checkClubOnlyHerePlural"
  | "checkOpenCandidatesSingle"
  | "checkOpenCandidatesPlural"
  | "checkDiverBothSexesSingle"
  | "checkDiverBothSexesPlural"
  | "checkDiverTwiceInEventSingle"
  | "checkDiverTwiceInEventPlural"
  | "checkNoVenue"
  | "checkTwinMeet"
  | "checkDatesFromPrint"
  | "checkEventsNotImportedSingle"
  | "checkEventsNotImportedPlural"
  | "checkParseProblemsSingle"
  | "checkParseProblemsPlural"
  | "meetChecksButton"
  | "meetChecksButtonLabel"
  | "meetChecksTitle"
  | "meetChecksClubGone"
  | "meetChecksCandidateGone"
  | "meetChecksResultsSingle"
  | "meetChecksResultsPlural"
  | "meetChecksTotals"
  | "meetChecksPrintedClub"
  | "meetChecksRank"
  | "meetChecksProblemLine"
  | "meetChecksNothing"
  | "meetsBulkBarLabel"
  | "meetsSelectedSingle"
  | "meetsSelectedPlural"
  | "meetsSelectionTooMany"
  | "meetsConfirmPublishSingle"
  | "meetsConfirmPublishPlural"
  | "meetsConfirmUnpublishSingle"
  | "meetsConfirmUnpublishPlural"
  | "meetsYesPublish"
  | "meetsYesUnpublish"
  | "meetsPublishedCountSingle"
  | "meetsPublishedCountPlural"
  | "meetsUnpublishedCountSingle"
  | "meetsUnpublishedCountPlural"
  | "meetsPasteLabel"
  | "meetsPastePlaceholder"
  | "meetsPasteApply"
  | "meetsPasteResult"
  | "sortBy"
  | "sortAscending"
  | "sortDescending"
  | "edit"
  | "edited"
  | "save"
  | "editMeetTitle"
  | "editMeetHint"
  | "fieldMeetName"
  | "fieldVenue"
  | "fieldCity"
  | "fieldStartDate"
  | "fieldEndDate"
  | "fieldLevel"
  | "levelNone"
  | "levelRegional"
  | "levelProvincial"
  | "levelNational"
  | "levelInternational"
  | "nameRequired"
  | "datesBothOrNone"
  | "datesOrder"
  | "meetEdited"
  | "rename"
  | "newName"
  | "renameDiverTitle"
  | "renameClubTitle"
  | "diverRenamed"
  | "clubRenamed"
  | "unhide"
  | "diverUnhidden"
  | "clubsListTitle"
  | "clubsListDesc"
  | "noClubs"
  | "mergesTitle"
  | "mergesDesc"
  | "noMerges"
  | "mergedRecord"
  | "keptRecord"
  | "mergedAtLine"
  | "mergesToCheck"
  | "clubsLine"
  | "ageGroupsLine"
  | "doubtFirstNames"
  | "doubtFamilyNames"
  | "doubtClubs"
  | "doubtAges"
  | "diverGone"
  | "undo"
  | "yesUndo"
  | "mergeUndone"
  | "clubMergesTitle"
  | "clubMergesDesc"
  | "noClubMerges"
  | "clubMergeLine"
  | "clubMergeResultsSingle"
  | "clubMergeResultsPlural"
  | "clubUndoFrom"
  | "clubUndoTo"
  | "clubMergeUndone"
  | "diverMergeInto"
  | "diverMergeKeepLabel"
  | "diverMergeConfirm"
  | "diverMergeHiddenNote"
  | "diverMergeYes"
  | "diverMerged"
  | "diverMergeShareEntry"
  | "navStatus"
  | "statusBudgetTitle"
  | "statusBudgetDesc"
  | "statusBudgetLineSingle"
  | "statusBudgetLinePlural"
  | "statusCalendarTitle"
  | "statusNoCalendar"
  | "statusSeason"
  | "statusEntries"
  | "statusChangedAt"
  | "statusCheckedAt"
  | "statusLastFailure"
  | "statusNever"
  | "statusRunsTitle"
  | "statusRunsDesc"
  | "colDay"
  | "colTimes"
  | "colPasses"
  | "colBooklets"
  | "colCalendar"
  | "colErrors"
  | "colRows"
  | "statusNoRequest"
  | "statusNotRecorded"
  | "statusInsertedSingle"
  | "statusInsertedPlural"
  | "statusRereadSingle"
  | "statusRereadPlural"
  | "statusLinkedSingle"
  | "statusLinkedPlural"
  | "statusSkippedSingle"
  | "statusSkippedPlural"
  | "statusUploadsSingle"
  | "statusUploadsPlural"
  | "calendarReplaced"
  | "calendarUnchanged"
  | "calendarFailed"
  | "statusProblemsTitle"
  | "statusProblemsDesc"
  | "statusProblemsSummarySingle"
  | "statusProblemsSummaryPlural"
  | "statusNoProblems"
  | "statusProblemCountSingle"
  | "statusProblemCountPlural"
  | "statusUnlinked"
  | "statusOriginal"
  | "statusParser"
  | "statusKindTimesSingle"
  | "statusKindTimesPlural"
  | "statusKindLinesSingle"
  | "statusKindLinesPlural"
  | "statusHiddenTitle"
  | "statusHiddenDesc"
  | "statusHiddenNone"
  | "keepHidden";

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
    colChecks: "Contrôles",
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
    candidatesShown: "{shown} affichés sur {total}",
    heldTitle: "Doublons que l’importation aurait fusionnés",
    heldDesc:
      "L’importation a jugé que chaque paire est un seul plongeur, sans la fusionner. Fusionnez ou refusez chacune.",
    candidatesLoading: "Chargement des candidats...",
    noCandidates: "Aucun candidat en attente de révision.",
    similarity: "Score de similarité\u00A0: {score}",
    aliasLine: "{name} ({sex}, clubs\u00A0: {clubs})",
    latestMeetLine: "Dernière compétition\u00A0: {meet}, {dates}",
    none: "Aucun",
    merge: "Fusionner",
    merged: "Candidat fusionné avec succès.",
    reject: "Rejeter",
    rejected: "Candidat rejeté.",
    clubsTitle: "Fusionner deux clubs",
    clubsDesc:
      "Transfère tous les alias et plongeurs du club source vers le club cible. Les nouvelles correspondances seront recalculées lors de la prochaine ingestion nocturne.",
    fromClub: "Club source (à supprimer)\u00A0:",
    toClub: "Club cible (à conserver)\u00A0:",
    chooseSource: "-- Choisir le club source --",
    chooseTarget: "-- Choisir le club cible --",
    mergeClubs: "Fusionner les clubs",
    pickTwo: "Veuillez sélectionner deux clubs distincts.",
    sameClub: "Le club source et le club cible doivent être différents.",
    clubsMerged:
      "Clubs fusionnés avec succès. Les nouvelles correspondances seront calculées au prochain passage.",
    diversTitle: "Recherche, masquage et fusion de plongeurs",
    diversDesc:
      "Rechercher un plongeur par nom ou identifiant exact. Un plongeur masqué est exclu de toute diffusion publique.",
    searchLabel: "Rechercher un plongeur\u00A0:",
    searchPlaceholder: "Nom ou ID exact...",
    search: "Rechercher",
    searching: "Recherche en cours...",
    noDivers: "Aucun plongeur trouvé.",
    hidden: "Masqué",
    visible: "Visible",
    hide: "Masquer",
    confirm: "Confirmer\u202F?",
    yesHide: "Oui, masquer",
    cancel: "Annuler",
    diverHidden: "Le plongeur {name} est maintenant masqué.",
    tooMany: "Plus de 50 résultats. Veuillez affiner votre recherche.",
    httpError: "Erreur HTTP {status}",
    conflictCandidateMerged: "Ce candidat a déjà été fusionné. La liste a été rechargée.",
    conflictCandidateRejected: "Ce candidat a déjà été rejeté. La liste a été rechargée.",
    conflictDiversShareEntry:
      "Ces deux plongeurs ont plongé ensemble (synchro ou équipe), ce sont donc deux personnes. Rejetez plutôt ce candidat.",
    conflictUndoLaterMerge:
      "Une fusion plus récente touche l’un de ces plongeurs. Annulez-la d’abord, puis celle-ci.",
    conflictUndoKeptGone:
      "Le plongeur conservé par cette fusion n’existe plus, donc la fusion ne peut pas être annulée.",
    conflictClubUndoLaterMerge:
      "Une fusion de clubs plus récente touche l’un de ces clubs. Annulez-la d’abord, puis celle-ci.",
    conflictClubUndoRowsChanged:
      "Des résultats de ces clubs ont changé depuis la fusion (un livret a été relu ou ajouté), donc la fusion ne peut plus être annulée.",
    conflictChanged:
      "Ces données ont changé depuis l’ouverture de la page, peut-être dans un autre onglet. La liste a été rechargée\u00A0: vérifiez-la et réessayez.",
    conflictNotSaved: "Rien n’a été enregistré. La liste a été rechargée\u00A0: réessayez.",
    close: "Fermer",
    collapseRail: "Réduire la barre latérale",
    expandRail: "Développer la barre latérale",
    meetsSearchLabel: "Rechercher des compétitions",
    meetsSearchPlaceholder: "Nom, lieu, ville, source ou dates…",
    meetsResultCount: "{count} sur {total}",
    noMatchingMeets: "Aucune compétition ne correspond à la recherche.",
    colSelect: "Sélection",
    meetsSelectRow: "Sélectionner {name}",
    meetsSelectAllShown: "Sélectionner les compétitions affichées",
    meetsStatusFilterLabel: "Statut",
    meetsStatusAll: "Tous",
    meetsSeasonFilterLabel: "Saison",
    meetsSeasonAll: "Toutes",
    meetsSeasonNone: "Sans date",
    meetsChecksLabel: "Contrôles",
    meetsChecksAll: "Tous",
    meetsChecksFilterClean: "Propres",
    meetsChecksFilterReview: "À vérifier",
    meetsFiltersToggle: "Filtres et tri",
    meetsFiltersToggleCount: "Filtres et tri ({count})",
    meetsChecksClean: "Propre",
    meetsChecksReviewSingle: "{count} à vérifier",
    meetsChecksReviewPlural: "{count} à vérifier",
    checkEmptyEventsSingle: "{count} épreuve sans résultat",
    checkEmptyEventsPlural: "{count} épreuves sans résultat",
    checkStandingsOnlySingle: "{count} épreuve en classement seul",
    checkStandingsOnlyPlural: "{count} épreuves en classement seul",
    checkTotalMismatchSingle: "{count} total différent des plongeons",
    checkTotalMismatchPlural: "{count} totaux différents des plongeons",
    checkNoClubSingle: "{count} résultat sans club",
    checkNoClubPlural: "{count} résultats sans club",
    checkNoStartDate: "Pas de date de début",
    checkVenueIsName: "Lieu identique au nom",
    checkNameNoCommaSingle:
      "{count} résultat dont le nom n’est pas écrit «\u00A0NOM, Prénom\u00A0»",
    checkNameNoCommaPlural:
      "{count} résultats dont le nom n’est pas écrit «\u00A0NOM, Prénom\u00A0»",
    checkDiverTwoClubsSingle: "{count} plongeur sous deux clubs",
    checkDiverTwoClubsPlural: "{count} plongeurs sous deux clubs",
    checkClubOnlyHereSingle: "{count} club absent des autres compétitions",
    checkClubOnlyHerePlural: "{count} clubs absents des autres compétitions",
    checkOpenCandidatesSingle: "{count} doublon possible à vérifier",
    checkOpenCandidatesPlural: "{count} doublons possibles à vérifier",
    checkDiverBothSexesSingle: "{count} plongeur dans des épreuves femmes et hommes",
    checkDiverBothSexesPlural: "{count} plongeurs dans des épreuves femmes et hommes",
    checkDiverTwiceInEventSingle: "{count} épreuve avec un plongeur inscrit deux fois",
    checkDiverTwiceInEventPlural: "{count} épreuves avec un plongeur inscrit deux fois",
    checkNoVenue: "Pas de lieu",
    checkTwinMeet: "Une autre compétition a le même nom et la même date",
    checkDatesFromPrint: "Date de début tirée de la date d’impression",
    checkEventsNotImportedSingle: "{count} épreuve imprimée mais pas importée",
    checkEventsNotImportedPlural: "{count} épreuves imprimées mais pas importées",
    checkParseProblemsSingle: "{count} problème de lecture",
    checkParseProblemsPlural: "{count} problèmes de lecture",
    meetChecksButton: "Voir le détail",
    meetChecksButtonLabel: "Voir le détail\u00A0: {name}",
    meetChecksTitle: "Vérifications\u00A0: {meet}",
    meetChecksClubGone: "Ce club n’existe plus.",
    meetChecksCandidateGone: "Ce doublon n’est plus ouvert.",
    meetChecksResultsSingle: "{count} résultat",
    meetChecksResultsPlural: "{count} résultats",
    meetChecksTotals: "Total imprimé {printed}, total des plongeons {dives}",
    meetChecksPrintedClub: "Club imprimé\u00A0: {club}",
    meetChecksRank: "Rang {rank}",
    meetChecksProblemLine: "Ligne {line}\u00A0: {reason}",
    meetChecksNothing: "Rien à lister.",
    meetsBulkBarLabel: "Compétitions sélectionnées",
    meetsSelectedSingle: "{count} sélectionnée",
    meetsSelectedPlural: "{count} sélectionnées",
    meetsSelectionTooMany:
      "Plus de 100 compétitions sélectionnées\u00A0: gardez-en 100 au plus pour publier ou retirer.",
    meetsConfirmPublishSingle: "Publier {count} compétition\u202F?",
    meetsConfirmPublishPlural: "Publier {count} compétitions\u202F?",
    meetsConfirmUnpublishSingle: "Retirer {count} compétition\u202F?",
    meetsConfirmUnpublishPlural: "Retirer {count} compétitions\u202F?",
    meetsYesPublish: "Oui, publier",
    meetsYesUnpublish: "Oui, retirer",
    meetsPublishedCountSingle: "{count} compétition publiée.",
    meetsPublishedCountPlural: "{count} compétitions publiées.",
    meetsUnpublishedCountSingle: "{count} compétition retirée.",
    meetsUnpublishedCountPlural: "{count} compétitions retirées.",
    meetsPasteLabel: "Sélectionner depuis une liste",
    meetsPastePlaceholder:
      "Collez un texte contenant des identifiants de compétition (64 caractères hexadécimaux)",
    meetsPasteApply: "Sélectionner",
    meetsPasteResult: "{matched} sélectionnées, {missing} introuvables",
    sortBy: "Trier par",
    sortAscending: "Croissant",
    sortDescending: "Décroissant",
    edit: "Modifier",
    edited: "Modifiée",
    save: "Enregistrer",
    editMeetTitle: "Modifier la compétition",
    editMeetHint: "Une nouvelle lecture du livret garde ces valeurs.",
    fieldMeetName: "Nom de la compétition",
    fieldVenue: "Lieu",
    fieldCity: "Ville",
    fieldStartDate: "Début",
    fieldEndDate: "Fin",
    fieldLevel: "Niveau",
    levelNone: "Non précisé",
    levelRegional: "Régional",
    levelProvincial: "Provincial",
    levelNational: "National",
    levelInternational: "International",
    nameRequired: "Le nom est obligatoire.",
    datesBothOrNone: "Indiquez les deux dates, ou aucune.",
    datesOrder: "La fin ne peut pas précéder le début.",
    meetEdited: "Compétition modifiée.",
    rename: "Renommer",
    newName: "Nouveau nom",
    renameDiverTitle: "Renommer le plongeur",
    renameClubTitle: "Renommer le club",
    diverRenamed: "Plongeur renommé\u00A0: {name}.",
    clubRenamed: "Club renommé\u00A0: {name}.",
    unhide: "Réafficher",
    diverUnhidden: "Le plongeur {name} est de nouveau visible.",
    clubsListTitle: "Renommer un club",
    clubsListDesc: "Le nouveau nom reste après chaque lecture de livret.",
    noClubs: "Aucun club stocké.",
    mergesTitle: "Fusions récentes",
    mergesDesc:
      "Toutes les fusions de plongeurs, automatiques ou faites à la main\u00A0: les douteuses d’abord, puis les autres, des plus récentes aux plus anciennes. Annuler une fusion rend au plongeur fusionné son nom, ses résultats et son statut, et rouvre les candidats que la fusion avait fermés. Les fusions faites avant cette version n’y figurent pas.",
    noMerges: "Aucune fusion récente.",
    mergedRecord: "Fiche fusionnée",
    keptRecord: "Fiche conservée",
    mergedAtLine: "Fusionnées le {time}",
    mergesToCheck: "Fusions à vérifier en premier\u00A0: {count} sur {total}.",
    clubsLine: "Clubs\u00A0: {clubs}",
    ageGroupsLine: "Groupes d’âge\u00A0: {ages}",
    doubtFirstNames: "Prénoms différents",
    doubtFamilyNames: "Noms de famille différents",
    doubtClubs: "Clubs différents",
    doubtAges: "Groupes d’âge trop éloignés",
    diverGone: "(plongeur supprimé)",
    undo: "Annuler la fusion",
    yesUndo: "Oui, annuler",
    mergeUndone: "Fusion annulée.",
    clubMergesTitle: "Fusions de clubs récentes",
    clubMergesDesc:
      "Les 20 dernières fusions de clubs, de la plus récente à la plus ancienne. Annuler une fusion recrée le club source avec ses codes et ses résultats, tant qu’aucun livret relu ou ajouté n’a changé ces résultats. Les fusions faites avant cette version n’y figurent pas.",
    noClubMerges: "Aucune fusion de clubs récente.",
    clubMergeLine: "{from} fusionné dans {to}",
    clubMergeResultsSingle: "{count} résultat",
    clubMergeResultsPlural: "{count} résultats",
    clubUndoFrom: "Club source rétabli\u00A0:",
    clubUndoTo: "Club cible conservé\u00A0:",
    clubMergeUndone: "Fusion de clubs annulée.",
    diverMergeInto: "Fusionner dans…",
    diverMergeKeepLabel: "Plongeur à garder",
    diverMergeConfirm:
      "Fusionner {discarded} dans {kept}\u202F? {kept} garde son nom et reçoit les résultats de {discarded}.",
    diverMergeHiddenNote: "L’un des deux est masqué\u00A0: {kept} le sera aussi.",
    diverMergeYes: "Oui, fusionner",
    diverMerged: "{discarded} fusionné dans {kept}.",
    diverMergeShareEntry:
      "Ces deux plongeurs ont plongé ensemble (synchro ou équipe), ce sont donc deux personnes. Ils ne peuvent pas être fusionnés.",
    navStatus: "État",
    statusBudgetTitle: "Écritures D1 aujourd’hui",
    statusBudgetDesc:
      "Lignes écrites aujourd’hui (jour UTC) par les lots d’ingestion acceptés par le Worker. Le Worker refuse les nouveaux lots dès que le jour atteint 1\u202F000\u202F000 lignes\u202F; le lot qui dépasse la limite reste enregistré, donc le compteur peut la dépasser. La nuit garde son propre compteur par course et peut s’arrêter plus tôt.",
    statusBudgetLineSingle: "{count} ligne sur {ceiling} (jour UTC {date})",
    statusBudgetLinePlural: "{count} lignes sur {ceiling} (jour UTC {date})",
    statusCalendarTitle: "Calendrier",
    statusNoCalendar: "Aucun calendrier stocké.",
    statusSeason: "Saison",
    statusEntries: "Compétitions listées",
    statusChangedAt: "Dernier changement",
    statusCheckedAt: "Dernière vérification",
    statusLastFailure: "Dernier échec",
    statusNever: "Aucune dans les 15 derniers jours",
    statusRunsTitle: "Nuits d’ingestion",
    statusRunsDesc:
      "Une ligne par jour UTC, d’après les requêtes que le Worker a reçues. Un jour sans requête veut dire que la nuit n’a pas joint le Worker\u00A0: son journal sur Formik et Healthchecks disent pourquoi.",
    colDay: "Jour (UTC)",
    colTimes: "Requêtes",
    colPasses: "Passes",
    colBooklets: "Livrets",
    colCalendar: "Calendrier",
    colErrors: "Erreurs",
    colRows: "Lignes écrites",
    statusNoRequest: "Aucune requête reçue",
    statusNotRecorded: "Pas encore enregistré",
    statusInsertedSingle: "{count} nouveau",
    statusInsertedPlural: "{count} nouveaux",
    statusRereadSingle: "{count} relu",
    statusRereadPlural: "{count} relus",
    statusLinkedSingle: "{count} lié",
    statusLinkedPlural: "{count} liés",
    statusSkippedSingle: "{count} ignoré",
    statusSkippedPlural: "{count} ignorés",
    statusUploadsSingle: "{count} PDF reçu",
    statusUploadsPlural: "{count} PDF reçus",
    calendarReplaced: "Remplacé",
    calendarUnchanged: "Inchangé",
    calendarFailed: "Échec",
    statusProblemsTitle: "Problèmes de lecture",
    statusProblemsDesc:
      "Chaque livret où le lecteur a signalé des lignes, le plus touché d’abord. Les raisons restent telles que le lecteur les écrit, en anglais.",
    statusProblemsSummarySingle: "{count} livret sur {files} a des problèmes.",
    statusProblemsSummaryPlural: "{count} livrets sur {files} ont des problèmes.",
    statusNoProblems: "Aucun problème de lecture.",
    statusProblemCountSingle: "{count} problème",
    statusProblemCountPlural: "{count} problèmes",
    statusUnlinked: "(sans compétition)",
    statusOriginal: "Livret original",
    statusParser: "Lecteur {version} · lu le {date} · {sha}",
    statusKindTimesSingle: "{count} fois",
    statusKindTimesPlural: "{count} fois",
    statusKindLinesSingle: "ligne {lines}",
    statusKindLinesPlural: "lignes {lines}",
    statusHiddenTitle: "Athlètes masqués automatiquement",
    statusHiddenDesc:
      "Masqués parce qu'ils peuvent être un athlète masqué\u00A0: créés par une relecture dans une compétition qui en comptait un, ou homonymes d'un athlète masqué. Gardez-les masqués, ou réaffichez-les s'il s'agit d'un autre athlète.",
    statusHiddenNone: "Aucun athlète en attente.",
    keepHidden: "Garder masqué",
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
    colChecks: "Checks",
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
    candidatesShown: "{shown} of {total} shown",
    heldTitle: "Pairs the import would have merged",
    heldDesc:
      "The import judged each pair to be one diver and did not merge it. Merge or reject each one.",
    candidatesLoading: "Loading candidates...",
    noCandidates: "No candidates waiting for review.",
    similarity: "Similarity score: {score}",
    aliasLine: "{name} ({sex}, clubs: {clubs})",
    latestMeetLine: "Latest meet: {meet}, {dates}",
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
    diversTitle: "Find, hide and merge divers",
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
    conflictCandidateMerged: "This candidate was already merged. The list has been reloaded.",
    conflictCandidateRejected: "This candidate was already rejected. The list has been reloaded.",
    conflictDiversShareEntry:
      "These two divers dove together (synchro or team), so they are two people. Reject this candidate instead.",
    conflictUndoLaterMerge:
      "A later merge involves one of these divers. Undo that merge first, then this one.",
    conflictUndoKeptGone:
      "The diver this merge kept no longer exists, so the merge cannot be undone.",
    conflictClubUndoLaterMerge:
      "A later club merge involves one of these clubs. Undo that merge first, then this one.",
    conflictClubUndoRowsChanged:
      "Results of these clubs changed since the merge (a booklet was read again or added), so the merge can no longer be undone.",
    conflictChanged:
      "This changed after the page opened, maybe in another tab. The list has been reloaded: check it and try again.",
    conflictNotSaved: "Nothing was saved. The list has been reloaded: try again.",
    close: "Close",
    collapseRail: "Collapse sidebar",
    expandRail: "Expand sidebar",
    meetsSearchLabel: "Search meets",
    meetsSearchPlaceholder: "Name, venue, city, source, or dates…",
    meetsResultCount: "{count} of {total}",
    noMatchingMeets: "No meets match your search.",
    colSelect: "Select",
    meetsSelectRow: "Select {name}",
    meetsSelectAllShown: "Select all shown",
    meetsStatusFilterLabel: "Status",
    meetsStatusAll: "All",
    meetsSeasonFilterLabel: "Season",
    meetsSeasonAll: "All",
    meetsSeasonNone: "No date",
    meetsChecksLabel: "Checks",
    meetsChecksAll: "All",
    meetsChecksFilterClean: "Clean",
    meetsChecksFilterReview: "To review",
    meetsFiltersToggle: "Filters and sort",
    meetsFiltersToggleCount: "Filters and sort ({count})",
    meetsChecksClean: "Clean",
    meetsChecksReviewSingle: "{count} to review",
    meetsChecksReviewPlural: "{count} to review",
    checkEmptyEventsSingle: "{count} event with no results",
    checkEmptyEventsPlural: "{count} events with no results",
    checkStandingsOnlySingle: "{count} standings-only event",
    checkStandingsOnlyPlural: "{count} standings-only events",
    checkTotalMismatchSingle: "{count} total not matching the dives",
    checkTotalMismatchPlural: "{count} totals not matching the dives",
    checkNoClubSingle: "{count} result with no club",
    checkNoClubPlural: "{count} results with no club",
    checkNoStartDate: "No start date",
    checkVenueIsName: "Venue repeats the name",
    checkNameNoCommaSingle: "{count} result whose name is not written “LAST, First”",
    checkNameNoCommaPlural: "{count} results whose name is not written “LAST, First”",
    checkDiverTwoClubsSingle: "{count} diver under two clubs",
    checkDiverTwoClubsPlural: "{count} divers under two clubs",
    checkClubOnlyHereSingle: "{count} club seen in no other meet",
    checkClubOnlyHerePlural: "{count} clubs seen in no other meet",
    checkOpenCandidatesSingle: "{count} possible duplicate to check",
    checkOpenCandidatesPlural: "{count} possible duplicates to check",
    checkDiverBothSexesSingle: "{count} diver in women's and men's events",
    checkDiverBothSexesPlural: "{count} divers in women's and men's events",
    checkDiverTwiceInEventSingle: "{count} event with a diver entered twice",
    checkDiverTwiceInEventPlural: "{count} events with a diver entered twice",
    checkNoVenue: "No venue",
    checkTwinMeet: "Another meet has the same name and date",
    checkDatesFromPrint: "Start date taken from the print date",
    checkEventsNotImportedSingle: "{count} event printed but not imported",
    checkEventsNotImportedPlural: "{count} events printed but not imported",
    checkParseProblemsSingle: "{count} parse problem",
    checkParseProblemsPlural: "{count} parse problems",
    meetChecksButton: "Show details",
    meetChecksButtonLabel: "Show details: {name}",
    meetChecksTitle: "Checks: {meet}",
    meetChecksClubGone: "This club no longer exists.",
    meetChecksCandidateGone: "This duplicate is no longer open.",
    meetChecksResultsSingle: "{count} result",
    meetChecksResultsPlural: "{count} results",
    meetChecksTotals: "Printed total {printed}, dive total {dives}",
    meetChecksPrintedClub: "Printed club: {club}",
    meetChecksRank: "Rank {rank}",
    meetChecksProblemLine: "Line {line}: {reason}",
    meetChecksNothing: "Nothing to list.",
    meetsBulkBarLabel: "Selected meets",
    meetsSelectedSingle: "{count} selected",
    meetsSelectedPlural: "{count} selected",
    meetsSelectionTooMany:
      "More than 100 meets selected: keep 100 or fewer to publish or unpublish.",
    meetsConfirmPublishSingle: "Publish {count} meet?",
    meetsConfirmPublishPlural: "Publish {count} meets?",
    meetsConfirmUnpublishSingle: "Unpublish {count} meet?",
    meetsConfirmUnpublishPlural: "Unpublish {count} meets?",
    meetsYesPublish: "Yes, publish",
    meetsYesUnpublish: "Yes, unpublish",
    meetsPublishedCountSingle: "{count} meet published.",
    meetsPublishedCountPlural: "{count} meets published.",
    meetsUnpublishedCountSingle: "{count} meet unpublished.",
    meetsUnpublishedCountPlural: "{count} meets unpublished.",
    meetsPasteLabel: "Select from list",
    meetsPastePlaceholder: "Paste text that holds meet slugs (64 hex characters)",
    meetsPasteApply: "Select",
    meetsPasteResult: "{matched} selected, {missing} not found",
    sortBy: "Sort by",
    sortAscending: "Ascending",
    sortDescending: "Descending",
    edit: "Edit",
    edited: "Edited",
    save: "Save",
    editMeetTitle: "Edit meet",
    editMeetHint: "A re-read of the booklet keeps these values.",
    fieldMeetName: "Meet name",
    fieldVenue: "Venue",
    fieldCity: "City",
    fieldStartDate: "Start",
    fieldEndDate: "End",
    fieldLevel: "Level",
    levelNone: "Not set",
    levelRegional: "Regional",
    levelProvincial: "Provincial",
    levelNational: "National",
    levelInternational: "International",
    nameRequired: "A name is required.",
    datesBothOrNone: "Enter both dates, or neither.",
    datesOrder: "The end cannot be before the start.",
    meetEdited: "Meet updated.",
    rename: "Rename",
    newName: "New name",
    renameDiverTitle: "Rename diver",
    renameClubTitle: "Rename club",
    diverRenamed: "Diver renamed to {name}.",
    clubRenamed: "Club renamed to {name}.",
    unhide: "Unhide",
    diverUnhidden: "{name} is visible again.",
    clubsListTitle: "Rename a club",
    clubsListDesc: "A new name stays after every booklet read.",
    noClubs: "No stored clubs.",
    mergesTitle: "Recent merges",
    mergesDesc:
      "Every diver merge, automatic or by hand: doubtful ones first, then the rest, newest first. Undoing one gives the merged diver back their name, results and status, and reopens the candidates the merge closed. Merges made before this version are not listed.",
    noMerges: "No recent merges.",
    mergedRecord: "Merged record",
    keptRecord: "Kept record",
    mergedAtLine: "Merged {time}",
    mergesToCheck: "Merges to check first: {count} of {total}.",
    clubsLine: "Clubs: {clubs}",
    ageGroupsLine: "Age groups: {ages}",
    doubtFirstNames: "First names differ",
    doubtFamilyNames: "Family names differ",
    doubtClubs: "Different clubs",
    doubtAges: "Age groups far apart",
    diverGone: "(diver removed)",
    undo: "Undo merge",
    yesUndo: "Yes, undo",
    mergeUndone: "Merge undone.",
    clubMergesTitle: "Recent club merges",
    clubMergesDesc:
      "The last 20 club merges, newest first. Undoing one brings the source club back with its codes and results, as long as no booklet read again or added has changed those results. Merges made before this version are not listed.",
    noClubMerges: "No recent club merges.",
    clubMergeLine: "{from} merged into {to}",
    clubMergeResultsSingle: "{count} result",
    clubMergeResultsPlural: "{count} results",
    clubUndoFrom: "Source club restored:",
    clubUndoTo: "Target club kept:",
    clubMergeUndone: "Club merge undone.",
    diverMergeInto: "Merge into…",
    diverMergeKeepLabel: "Diver to keep",
    diverMergeConfirm:
      "Merge {discarded} into {kept}? {kept} keeps its name and gets {discarded}'s results.",
    diverMergeHiddenNote: "One of them is hidden, so {kept} will be hidden too.",
    diverMergeYes: "Yes, merge",
    diverMerged: "{discarded} merged into {kept}.",
    diverMergeShareEntry:
      "These two divers dove together (synchro or team), so they are two people and cannot be merged.",
    navStatus: "Status",
    statusBudgetTitle: "D1 writes today",
    statusBudgetDesc:
      "Rows written today (UTC day) by the ingest batches the Worker accepted. The Worker refuses new ingest batches once today reaches 1,000,000 rows; the batch that crosses the limit still commits, so the count can pass it. The nightly keeps its own per-run count and can stop earlier.",
    statusBudgetLineSingle: "{count} of {ceiling} rows (UTC day {date})",
    statusBudgetLinePlural: "{count} of {ceiling} rows (UTC day {date})",
    statusCalendarTitle: "Calendar",
    statusNoCalendar: "No calendar stored.",
    statusSeason: "Season",
    statusEntries: "Listed meets",
    statusChangedAt: "Last changed",
    statusCheckedAt: "Last checked",
    statusLastFailure: "Last failure",
    statusNever: "None in the last 15 days",
    statusRunsTitle: "Nightly runs",
    statusRunsDesc:
      "One row per UTC day, from the requests the Worker received. A day with no request means the nightly never reached the Worker: its log on Formik and Healthchecks say why.",
    colDay: "Day (UTC)",
    colTimes: "Requests",
    colPasses: "Passes",
    colBooklets: "Booklets",
    colCalendar: "Calendar",
    colErrors: "Errors",
    colRows: "Rows written",
    statusNoRequest: "No request received",
    statusNotRecorded: "Not recorded yet",
    statusInsertedSingle: "{count} new",
    statusInsertedPlural: "{count} new",
    statusRereadSingle: "{count} re-read",
    statusRereadPlural: "{count} re-read",
    statusLinkedSingle: "{count} linked",
    statusLinkedPlural: "{count} linked",
    statusSkippedSingle: "{count} skipped",
    statusSkippedPlural: "{count} skipped",
    statusUploadsSingle: "{count} PDF received",
    statusUploadsPlural: "{count} PDFs received",
    calendarReplaced: "Replaced",
    calendarUnchanged: "Unchanged",
    calendarFailed: "Failed",
    statusProblemsTitle: "Parse problems",
    statusProblemsDesc:
      "Each booklet whose parser flagged lines, most problems first. Reasons stay as the parser wrote them, in English.",
    statusProblemsSummarySingle: "{count} of {files} booklets has problems.",
    statusProblemsSummaryPlural: "{count} of {files} booklets have problems.",
    statusNoProblems: "No parse problems.",
    statusProblemCountSingle: "{count} problem",
    statusProblemCountPlural: "{count} problems",
    statusUnlinked: "(no meet)",
    statusOriginal: "Original booklet",
    statusParser: "Parser {version} · read {date} · {sha}",
    statusKindTimesSingle: "{count} time",
    statusKindTimesPlural: "{count} times",
    statusKindLinesSingle: "line {lines}",
    statusKindLinesPlural: "lines {lines}",
    statusHiddenTitle: "Athletes hidden automatically",
    statusHiddenDesc:
      "Hidden because they may be a hidden athlete: created by a re-read in a meet that held one, or namesakes of a hidden athlete. Keep them hidden, or unhide them if they are someone else.",
    statusHiddenNone: "No athlete waiting.",
    keepHidden: "Keep hidden",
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
  | "showEarlierSeasons"
  | "noClubs"
  | "noAthletes"
  | "noDate"
  | "originalPdf"
  | "originalPages"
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
  | "sortBy"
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
  | "scoreNotCounted"
  | "divesOf"
  | "standingsOnlyNote"
  | "finalRank"
  | "searchLabel"
  | "search"
  | "searchHint"
  | "tooMany"
  | "clubsLine"
  | "results"
  | "clubAthletes"
  | "clubMeets"
  | "clubAllMeets"
  | "clubBest"
  | "clubBestNote"
  | "clubAgeGroups"
  | "clubAgeGroup"
  | "seasonRanking"
  | "seasonRankingNote"
  | "noRanking"
  | "bestInDiveTen"
  | "bestInDiveTenNote"
  | "clubSeasons"
  | "colSeason"
  | "medals"
  | "medalGold"
  | "medalSilver"
  | "medalBronze"
  | "medalsNote"
  | "latestMeet"
  | "meetCountSingle"
  | "meetCountPlural"
  | "eventCountSingle"
  | "eventCountPlural"
  | "athleteCountSingle"
  | "athleteCountPlural"
  | "diverCountSingle"
  | "diverCountPlural"
  | "pairCountSingle"
  | "pairCountPlural"
  | "teamCountSingle"
  | "teamCountPlural"
  | "scoreRound"
  | "scoreDd"
  | "scorePenalty"
  | "scorePoints"
  | "scoreTotal"
  | "scoreRank"
  | "privacyNotice"
  | "privacyNoticeSettings"
  | "privacyPolicyLink"
  | "supportLink"
  | "appStoreLink"
  | "previewNote"
  | "metaDescription"
  | "following"
  | "follow"
  | "followingStatus"
  | "navSettings"
  | "followedDivers"
  | "noFollowed"
  | "followLimitReached"
  | "followLimitLink"
  | "languageHint"
  | "province"
  | "calendarNoProvince"
  | "noMeetsProvince"
  | "offline"
  | "offlineNote"
  | "dataSources"
  | "privacy"
  | "notFound"
  | "notFoundDetail"
  | "notFoundMeetsLink"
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
  | "calendarLinkRegistration"
  | "calendarLinkResults"
  | "calendarLinkSchedule"
  | "calendarLinkProgram"
  | "calendarLinkEligibility"
  | "calendarLinkTechnical"
  | "calendarLinkDetails"
  | "calendarView"
  | "calendarViewList"
  | "calendarViewMonth"
  | "calendarSortLevel"
  | "calendarPrevMonth"
  | "calendarNextMonth"
  | "calendarMonthEmpty"
  | "calendarDayOne"
  | "calendarDayMany"
  | "levelRegional"
  | "levelProvincial"
  | "levelNational"
  | "levelInternational"
  | "filterLevel"
  | "offlineSearchNote"
  | "offlineSearchMissing"
  | "resultsView"
  | "viewByMeet"
  | "viewByBoard"
  | "bestTotals"
  | "diveCountSingle"
  | "diveCountPlural"
  | "mixedSynchro"
  | "personalBest"
  | "personalBestOf"
  | "personalBests"
  | "bestPerDive"
  | "allTime"
  | "year"
  | "board"
  | "noPersonalBests"
  | "progress"
  | "progressSummary"
  | "progressResults"
  | "placeTitle"
  | "placeClub"
  | "placeAgeGroup"
  | "placeValue"
  | "placeTied"
  | "placeScope"
  | "placeDives"
  | "compare"
  | "compareWith"
  | "compareOther"
  | "compareNote"
  | "noResult"
  | "seasonBests"
  | "medalCounts"
  | "noMedals"
  | "sharedMeets"
  | "noSharedMeets"
  | "colEventType"
  | "diveGroup"
  | "diveDirection"
  | "diveSomersaults"
  | "diveTwists"
  | "divePosition"
  | "diveFlying"
  | "diveForward"
  | "diveBack"
  | "diveReverse"
  | "diveInward"
  | "diveTwisting"
  | "diveArmstand"
  | "diveDdByBoard"
  | "diveBoard"
  | "diveDdNote"
  | "diveTimes"
  | "diveBest"
  | "diveAverage"
  | "diveAllBoards"
  | "diveRecordNote"
  | "diveNeverDone";

/** Each province's name, and `inFr`, the French "in that province". */
export const PROVINCE_NAMES: Record<Province, Record<Lang | "inFr", string>> = {
  QC: { fr: "Québec", en: "Quebec", inFr: "au Québec" },
  ON: { fr: "Ontario", en: "Ontario", inFr: "en Ontario" },
  BC: { fr: "Colombie-Britannique", en: "British Columbia", inFr: "en Colombie-Britannique" },
  AB: { fr: "Alberta", en: "Alberta", inFr: "en Alberta" },
  SK: { fr: "Saskatchewan", en: "Saskatchewan", inFr: "en Saskatchewan" },
  MB: { fr: "Manitoba", en: "Manitoba", inFr: "au Manitoba" },
  NL: {
    fr: "Terre-Neuve-et-Labrador",
    en: "Newfoundland and Labrador",
    inFr: "à Terre-Neuve-et-Labrador",
  },
};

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
    showEarlierSeasons: "Afficher les saisons précédentes",
    noClubs: "Aucun club trouvé.",
    noAthletes: "Aucun athlète trouvé.",
    noDate: "Date inconnue",
    originalPdf: "Résultats originaux (PDF)",
    originalPages: "Résultats originaux (pages web)",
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
    sortBy: "Trier par",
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
    carried: "Points reportés\u00A0: {points}",
    droppedNote: "Les notes barrées ne comptent pas.",
    scoreNotCounted: "ne compte pas",
    divesOf: "Plongeons de {name}\u00A0: {total}",
    standingsOnlyNote: "Le livret ne donne que le classement final de cette épreuve.",
    finalRank: "Rang final\u00A0: {rank}",
    searchLabel: "Nom de l'athlète",
    search: "Rechercher",
    searchHint: "Au moins 2 lettres.",
    tooMany: "Plus de 50 résultats; précisez la recherche.",
    clubsLine: "Club(s)\u00A0: {clubs}",
    results: "Résultats",
    clubAthletes: "Athlètes",
    clubMeets: "Compétitions",
    clubAllMeets: "Voir les {count} compétitions",
    clubBest: "Meilleurs athlètes par épreuve",
    clubBestNote: "Classés selon les médailles, puis le nom.",
    clubAgeGroups: "Groupes d’âge",
    clubAgeGroup: "Groupe {group}",
    seasonRanking: "Classement de la saison",
    seasonRankingNote:
      "Meilleur total de chaque athlète, toutes les compétitions de la saison (1er septembre au 31 août). Seuls les totaux comparables sont classés ensemble\u00A0: même épreuve, même groupe d’âge, même nombre de plongeons et mêmes hauteurs.",
    noRanking: "Aucun total comparable pour cette saison.",
    bestInDiveTen: "Meilleurs résultats dans DiveTen",
    bestInDiveTenNote:
      "Le meilleur total du club parmi les résultats publiés dans DiveTen, par groupe d’âge. Ce ne sont pas des records officiels.",
    clubSeasons: "Saisons",
    colSeason: "Saison",
    medals: "Médailles",
    medalGold: "Or",
    medalSilver: "Argent",
    medalBronze: "Bronze",
    medalsNote:
      "Places 1 à 3 de la ronde décisive (la finale, ou la ronde unique), sans les visiteurs ni les inscriptions hors concours.",
    latestMeet: "Dernière compétition",
    meetCountSingle: "1 compétition",
    meetCountPlural: "{count} compétitions",
    eventCountSingle: "1 épreuve",
    eventCountPlural: "{count} épreuves",
    athleteCountSingle: "1 athlète",
    athleteCountPlural: "{count} athlètes",
    diverCountSingle: "1 plongeur",
    diverCountPlural: "{count} plongeurs",
    pairCountSingle: "1 duo",
    pairCountPlural: "{count} duos",
    teamCountSingle: "1 équipe",
    teamCountPlural: "{count} équipes",
    diveGroup: "Groupe",
    diveDirection: "Direction du départ",
    diveSomersaults: "Sauts périlleux",
    diveTwists: "Vrilles",
    divePosition: "Position",
    diveFlying: "pris au vol",
    diveForward: "Avant",
    diveBack: "Arrière",
    diveReverse: "Renversé",
    diveInward: "Retourné",
    diveTwisting: "Vrille",
    diveArmstand: "Équilibre",
    diveDdByBoard: "DD par hauteur",
    diveBoard: "Hauteur",
    diveDdNote:
      "DD imprimés dans les épreuves individuelles, chacun avec le nombre de plongeons. Une compétition peut fixer un autre DD pour un groupe d’âge.",
    diveTimes: "Fois",
    diveBest: "Meilleurs points",
    diveAverage: "Points moyens",
    diveAllBoards: "Toutes les hauteurs",
    diveRecordNote:
      "Plongeons individuels et par équipe des compétitions publiées. Les plongeons synchro et du concours de rip ne comptent pas.",
    diveNeverDone:
      "Aucun plongeon individuel ou par équipe avec ce code dans les compétitions publiées.",
    scoreRound: "Tour",
    scoreDd: "DD",
    scorePenalty: "Pén.",
    scorePoints: "Points",
    scoreTotal: "Cumul",
    scoreRank: "Rang",
    privacyNotice:
      "Pour masquer ce profil, écrivez à l'adresse donnée dans la politique de confidentialité.",
    privacyNoticeSettings:
      "Pour masquer un profil, écrivez à l'adresse donnée dans la politique de confidentialité.",
    privacyPolicyLink: "Politique de confidentialité",
    supportLink: "Aide",
    appStoreLink: "Télécharger DiveTen sur l'App Store",
    previewNote: "Aperçu non officiel, non affilié à Plongeon Québec ni à Diving Plongeon Canada",
    metaDescription: "Résultats de plongeon\u00A0: compétitions, épreuves, plongeons et athlètes.",
    following: "Suivis",
    follow: "Suivre",
    followingStatus: "Suivi",
    navSettings: "Réglages",
    followedDivers: "Plongeurs suivis",
    noFollowed:
      "Aucun plongeur suivi pour l'instant. Cherchez un athlète et touchez Suivre sur sa fiche.",
    followLimitReached:
      "Vous suivez déjà {count} plongeurs. Cessez d'en suivre un pour en ajouter un autre.",
    followLimitLink: "Voir les plongeurs suivis",
    languageHint:
      "Changez de langue avec FR ou EN, dans la barre du haut ou en bas du menu latéral.",
    province: "Province",
    calendarNoProvince: "Pas encore de calendrier pour cette province.",
    noMeetsProvince: "Aucune compétition publiée {province} pour l'instant.",
    offline: "Hors ligne",
    offlineNote:
      "Les pages que vous ouvrez sont gardées sur cet appareil pour les consulter hors ligne. La recherche d'athlètes marche aussi hors ligne une fois Athlètes ouvert en ligne.",
    dataSources: "Sources des données",
    privacy: "Confidentialité",
    notFound: "Page introuvable",
    notFoundDetail: "Cette page n'existe pas ou n'est pas publiée.",
    notFoundMeetsLink: "Voir les compétitions",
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
    calendarSportity: "Code Sportity\u00A0: {code}",
    calendarLinkInvitation: "Invitation",
    calendarLinkRegistration: "Formulaire d'inscription",
    calendarLinkResults: "Résultats",
    calendarLinkSchedule: "Horaire",
    calendarLinkProgram: "Programme officiel",
    calendarLinkEligibility: "Liste d'éligibilité",
    calendarLinkTechnical: "Devis technique",
    calendarLinkDetails: "Détails",
    calendarView: "Affichage",
    calendarViewList: "Liste",
    calendarViewMonth: "Mois",
    calendarSortLevel: "Niveau",
    calendarPrevMonth: "Mois précédent",
    calendarNextMonth: "Mois suivant",
    calendarMonthEmpty: "Aucune compétition ce mois-ci.",
    calendarDayOne: "1 compétition",
    calendarDayMany: "{count} compétitions",
    levelRegional: "Régional",
    levelProvincial: "Provincial",
    levelNational: "National",
    levelInternational: "International",
    filterLevel: "Filtrer par niveau",
    offlineSearchNote: "Recherche hors ligne, liste du {date}",
    offlineSearchMissing:
      "Recherche hors ligne indisponible\u00A0: ouvrez Athlètes une fois en ligne sur cet appareil.",
    resultsView: "Affichage des résultats",
    viewByMeet: "Par compétition",
    viewByBoard: "Par tremplin",
    bestTotals: "Meilleurs totaux",
    diveCountSingle: "{count} plongeon",
    diveCountPlural: "{count} plongeons",
    mixedSynchro: "Mixte",
    personalBest: "Record personnel",
    personalBestOf: "Record personnel\u00A0: {name}",
    personalBests: "Records personnels",
    bestPerDive: "Meilleur par plongeon",
    allTime: "Depuis toujours",
    year: "Année",
    board: "Tremplin",
    noPersonalBests: "Aucun total ni plongeon compté pour le moment.",
    progress: "Progression",
    progressSummary:
      "{label}\u00A0: {count} résultats, de {first} points ({firstDate}) à {last} points ({lastDate}), maximum {max}",
    progressResults: "Liste des résultats",
    placeTitle: "Rang dans DiveTen",
    placeClub: "Dans le club {club}",
    placeAgeGroup: "Dans le groupe d'âge",
    placeValue: "Rang {place} sur {of}",
    placeTied: "égalité",
    placeScope:
      "Rang parmi les résultats dans DiveTen, toutes années confondues\u00A0: même tremplin, même type d'épreuve, même sexe, même groupe d'âge, même nombre de plongeons et mêmes hauteurs. Les entrées hors concours et les résultats dont les plongeons sont incomplets ne comptent pas. Chaque résultat compte, y compris plusieurs d'une même personne.",
    placeDives: "Voir les plongeons",
    compare: "Comparer",
    compareWith: "Comparer {name} avec…",
    compareOther: "Choisir un autre athlète",
    compareNote:
      "Seuls les totaux de même épreuve, hauteurs, groupe d'âge et nombre de plongeons sont mis côte à côte.",
    noResult: "Aucun résultat",
    seasonBests: "Meilleurs de la saison",
    medalCounts: "Or\u00A0: {gold} · Argent\u00A0: {silver} · Bronze\u00A0: {bronze}",
    noMedals: "Aucune médaille.",
    sharedMeets: "Compétitions communes",
    noSharedMeets: "Aucune compétition commune.",
    colEventType: "Épreuve",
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
    showEarlierSeasons: "Show earlier seasons",
    noClubs: "No clubs found.",
    noAthletes: "No athlete found.",
    noDate: "Date unknown",
    originalPdf: "Original results (PDF)",
    originalPages: "Original results (web pages)",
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
    sortBy: "Sort by",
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
    scoreNotCounted: "does not count",
    divesOf: "Dives by {name}: {total}",
    standingsOnlyNote: "The booklet prints only the final standings for this event.",
    finalRank: "Final rank: {rank}",
    searchLabel: "Athlete name",
    search: "Search",
    searchHint: "At least 2 letters.",
    tooMany: "More than 50 results; narrow the search.",
    clubsLine: "Club(s): {clubs}",
    results: "Results",
    clubAthletes: "Athletes",
    clubMeets: "Meets",
    clubAllMeets: "Show all {count} meets",
    clubBest: "Best athletes by event",
    clubBestNote: "Ranked by medals, then name.",
    clubAgeGroups: "Age groups",
    clubAgeGroup: "Group {group}",
    seasonRanking: "Season ranking",
    seasonRankingNote:
      "Each athlete’s best total across all meets of the season (1 September to 31 August). Only comparable totals are ranked together: same event, age group, number of dives and heights.",
    noRanking: "No comparable total for this season.",
    bestInDiveTen: "Best in DiveTen",
    bestInDiveTenNote:
      "The club’s best total among the results published in DiveTen, by age group. These are not official records.",
    clubSeasons: "Seasons",
    colSeason: "Season",
    medals: "Medals",
    medalGold: "Gold",
    medalSilver: "Silver",
    medalBronze: "Bronze",
    medalsNote:
      "Places 1 to 3 in the deciding round (the final, or the only round), without visitors or exhibition entries.",
    latestMeet: "Latest meet",
    meetCountSingle: "1 meet",
    meetCountPlural: "{count} meets",
    eventCountSingle: "1 event",
    eventCountPlural: "{count} events",
    athleteCountSingle: "1 athlete",
    athleteCountPlural: "{count} athletes",
    diverCountSingle: "1 diver",
    diverCountPlural: "{count} divers",
    pairCountSingle: "1 pair",
    pairCountPlural: "{count} pairs",
    teamCountSingle: "1 team",
    teamCountPlural: "{count} teams",
    diveGroup: "Group",
    diveDirection: "Take-off direction",
    diveSomersaults: "Somersaults",
    diveTwists: "Twists",
    divePosition: "Position",
    diveFlying: "flying",
    diveForward: "Forward",
    diveBack: "Back",
    diveReverse: "Reverse",
    diveInward: "Inward",
    diveTwisting: "Twisting",
    diveArmstand: "Armstand",
    diveDdByBoard: "DD by board",
    diveBoard: "Board",
    diveDdNote:
      "DDs as printed in individual events, each with the number of dives. A meet may set another DD for an age group.",
    diveTimes: "Times",
    diveBest: "Best points",
    diveAverage: "Average points",
    diveAllBoards: "All boards",
    diveRecordNote:
      "Individual and team dives in published meets. Synchro and rip contest dives are left out.",
    diveNeverDone: "No individual or team dive with this code in published meets.",
    scoreRound: "Round",
    scoreDd: "DD",
    scorePenalty: "Pen.",
    scorePoints: "Points",
    scoreTotal: "Total",
    scoreRank: "Rank",
    privacyNotice: "To hide this profile, write to the address given in the privacy policy.",
    privacyNoticeSettings: "To hide a profile, write to the address given in the privacy policy.",
    privacyPolicyLink: "Privacy policy",
    supportLink: "Support",
    appStoreLink: "Get DiveTen on the App Store",
    previewNote:
      "Unofficial preview, not affiliated with Plongeon Québec or Diving Plongeon Canada",
    metaDescription: "Diving results: meets, events, dives and athletes.",
    following: "Following",
    follow: "Follow",
    followingStatus: "Following",
    navSettings: "Settings",
    followedDivers: "Followed divers",
    noFollowed: "You don't follow any divers yet. Find an athlete and tap Follow on their page.",
    followLimitReached: "You already follow {count} divers. Unfollow one to add another.",
    followLimitLink: "See followed divers",
    languageHint:
      "Change the language with FR or EN, in the top bar or at the bottom of the side menu.",
    province: "Province",
    calendarNoProvince: "No calendar for this province yet.",
    noMeetsProvince: "No {province} meets published yet.",
    offline: "Offline",
    offlineNote:
      "Pages you open are kept on this device so you can read them offline. Athlete search also works offline once you have opened Athletes online.",
    dataSources: "Data sources",
    privacy: "Privacy",
    notFound: "Page not found",
    notFoundDetail: "This page does not exist or is not published.",
    notFoundMeetsLink: "See meets",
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
    calendarLinkResults: "Results",
    calendarLinkSchedule: "Schedule",
    calendarLinkProgram: "Official program",
    calendarLinkEligibility: "Eligibility list",
    calendarLinkTechnical: "Technical package",
    calendarLinkDetails: "Details",
    calendarView: "View",
    calendarViewList: "List",
    calendarViewMonth: "Month",
    calendarSortLevel: "Level",
    calendarPrevMonth: "Previous month",
    calendarNextMonth: "Next month",
    calendarMonthEmpty: "No meets this month.",
    calendarDayOne: "1 meet",
    calendarDayMany: "{count} meets",
    levelRegional: "Regional",
    levelProvincial: "Provincial",
    levelNational: "National",
    levelInternational: "International",
    filterLevel: "Filter by level",
    offlineSearchNote: "Offline search, list from {date}",
    offlineSearchMissing:
      "Offline search is not ready: open Athletes once while online on this device.",
    resultsView: "Results view",
    viewByMeet: "By meet",
    viewByBoard: "By board",
    bestTotals: "Best totals",
    diveCountSingle: "{count} dive",
    diveCountPlural: "{count} dives",
    mixedSynchro: "Mixed",
    personalBest: "Personal best",
    personalBestOf: "Personal best: {name}",
    personalBests: "Personal Bests",
    bestPerDive: "Best per dive",
    allTime: "All time",
    year: "Year",
    board: "Board",
    noPersonalBests: "No counted total or dive yet.",
    progress: "Progress",
    progressSummary:
      "{label}: {count} results, from {first} points ({firstDate}) to {last} points ({lastDate}), highest {max}",
    progressResults: "List of results",
    placeTitle: "Place in DiveTen",
    placeClub: "In the club {club}",
    placeAgeGroup: "In the age group",
    placeValue: "Place {place} of {of}",
    placeTied: "tied",
    placeScope:
      "Place among results in DiveTen, all years: same board, event kind, sex, age group, number of dives and dive heights. Exhibition entries and results with incomplete dives are not counted. Every result counts, including several by the same diver.",
    placeDives: "See the dives",
    compare: "Compare",
    compareWith: "Compare {name} with…",
    compareOther: "Pick another athlete",
    compareNote:
      "Only totals with the same event, heights, age group and number of dives are side by side.",
    noResult: "No result",
    seasonBests: "Season bests",
    medalCounts: "Gold: {gold} · Silver: {silver} · Bronze: {bronze}",
    noMedals: "No medals.",
    sharedMeets: "Meets they both dived in",
    noSharedMeets: "No meet in common.",
    colEventType: "Event",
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

/**
 * An event's sex word: the one its booklet title starts with ("Filles", "Hommes"), else "Femmes",
 * "Hommes" or "Mixte" from its sex; "" when neither tells.
 */
export function sexWord(title: string, sex: "F" | "M" | "X" | null, lang: Lang): string {
  const trimmed = title.trimStart();
  const prefix = SEX_PREFIXES.find((entry) => entry.re.test(trimmed));
  if (prefix) return prefix[lang];
  return sex === null ? "" : SEX_FALLBACK[sex][lang];
}

export function roundLabel(round: EventTable["round"], lang: Lang): string | null {
  if (!round) return null;
  return ROUND_LABELS[round]?.[lang] ?? null;
}

/** The order boards are listed in; null takes events with no known board. */
export const APPARATUS_ORDER: Array<EventTable["apparatus"]> = [
  "1m",
  "3m",
  "platform",
  "synchro_3m",
  "synchro_10m",
  "team",
  "handstand",
  "high_diving",
  "rip",
  null,
];

/** A no-break space keeps a height and its "m" on one line. */
export function boardLabel(apparatus: EventTable["apparatus"], lang: Lang): string {
  switch (apparatus) {
    case "1m":
      return "1\u00A0m";
    case "3m":
      return "3\u00A0m";
    case "platform":
      return lang === "fr" ? "Plate-forme" : "Platform";
    case "synchro_3m":
      return "Synchro 3\u00A0m";
    case "synchro_10m":
      return "Synchro 10\u00A0m";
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

/** A calendar document link's kind: the leading words of its label, folded as `calendarLinkKind`
 * folds it, and the text it shows. `prefix`: a longer label that starts with the words and a space
 * matches too; without it only the whole label does, so "Résultats finaux" stays as printed. The
 * iOS app keeps the same table (`CalendarLinks` in `Presentation.swift`). */
export interface CalendarLinkKind {
  words: string;
  prefix: boolean;
  key: AppKey;
}

const CALENDAR_LINK_KINDS: readonly CalendarLinkKind[] = [
  { words: "invitation", prefix: false, key: "calendarLinkInvitation" },
  { words: "formulaire d'inscription", prefix: false, key: "calendarLinkRegistration" },
  { words: "resultats", prefix: false, key: "calendarLinkResults" },
  { words: "horaire", prefix: true, key: "calendarLinkSchedule" },
  { words: "programme officiel", prefix: true, key: "calendarLinkProgram" },
  { words: "liste d'eligibilite", prefix: true, key: "calendarLinkEligibility" },
  { words: "devis technique", prefix: true, key: "calendarLinkTechnical" },
  { words: "details", prefix: true, key: "calendarLinkDetails" },
];

/** A link label's kind, and whether the label is the kind's words alone; null for any other label.
 * The label is folded first: trimmed, inner spaces collapsed, lower case, ’ as ', accents dropped. */
export function calendarLinkKind(label: string): { kind: CalendarLinkKind; exact: boolean } | null {
  const folded = label
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replaceAll("’", "'")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  for (const kind of CALENDAR_LINK_KINDS) {
    if (folded === kind.words) return { kind, exact: true };
    if (kind.prefix && folded.startsWith(`${kind.words} `)) return { kind, exact: false };
  }
  return null;
}

/** What a calendar link shows in `lang`: its kind's text, except that French keeps a label longer
 * than its kind's words ("Horaire préliminaire des épreuves"); any other label shows as printed. */
export function calendarLinkLabel(label: string, lang: Lang): string {
  const match = calendarLinkKind(label);
  if (match === null || (lang === "fr" && !match.exact)) return label;
  return APP_TEXT[lang][match.kind.key];
}

/** An age group as event labels print it: no "- Groupe", Other/Autre in the page language. */
export function cleanAgeGroup(ageGroup: string, lang: Lang): string {
  return ageGroup
    .replace(/\s*-\s*Groupe?\b/i, "")
    .replace(/\b(?:Other|Autre)\b/gi, lang === "fr" ? "Autre" : "Other")
    .replace(/\s+/g, " ")
    .trim();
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

  const word = sexWord(e.title, e.sex, lang);
  // A team, the handstand event and high diving print no round. Another event without a round
  // gets a composed label only when its sex is known; otherwise the booklet title stays.
  const roundless =
    e.apparatus === "team" || e.apparatus === "handstand" || e.apparatus === "high_diving";
  if (e.round === null && !roundless && !word) return e.title;

  const ageGroup = cleanAgeGroup(e.age_group, lang);

  const board = boardLabel(e.apparatus, lang);
  const roundWord = e.round === null ? "" : ROUND_LABELS[e.round][lang];

  // French puts the sex after the noun: `Équipe mixte`, `Mixed Team`.
  if (e.apparatus === "team" && lang === "fr") {
    return [board, word.toLowerCase(), ageGroup, roundWord].filter(Boolean).join(" ");
  }
  return [word, ageGroup, board, roundWord].filter(Boolean).join(" ");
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

/** "Mai 2026" / "May 2026" for a start date (UTC); null when it is missing or invalid. */
export function formatMonth(start: string | null, lang: Lang): string | null {
  const date = start ? parseUtcDate(start) : null;
  if (!date) return null;
  const text = new Intl.DateTimeFormat(lang === "fr" ? "fr-CA" : "en-CA", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}
