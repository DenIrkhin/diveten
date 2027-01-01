// Plongeon Québec lists its recent seasons on one results index; the ingest CLI reads the season
// pages it links plus the archive pages listed below (see `expandSeasonIndex` in ingest/index.ts).
// diving.ca pages list every year; links naming FIRST_SEASON_START_YEAR or later are kept
// (`extractPdfLinksFromHtml`).
export const SEASON_INDEX_PAGE = "https://www.plongeon.qc.ca/competitions-resultats";
/**
 * Oldest season read, by start year: 1996 reads 1996-1997 and every later season. Which meets
 * publish by themselves is the Worker's own rule (`NEVER_AUTO_PUBLISH_BEFORE`).
 */
export const FIRST_SEASON_START_YEAR = 1996;

/**
 * Inclusive start-year range of calendar seasons: `FIRST_SEASON_START_YEAR` through the current
 * season's start year plus one. A season starts on 1 September at 00:00 UTC.
 */
export function seasonStartYearBounds(now: Date): { min: number; max: number } {
  return {
    min: FIRST_SEASON_START_YEAR,
    max: now.getUTCFullYear() + (now.getUTCMonth() >= 8 ? 1 : 0),
  };
}

/** Seasons run 1 September to 31 August: the first day of the oldest season read. */
export const FIRST_SEASON_START_DATE = `${FIRST_SEASON_START_YEAR}-09-01`;

/**
 * True when a booklet's meet starts before the oldest season read. A missing or malformed date is
 * not before it: that booklet is kept, unpublished, for the owner to judge.
 */
export function isBeforeFirstSeason(startDate: string | null): boolean {
  return (
    startDate !== null &&
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    startDate < FIRST_SEASON_START_DATE
  );
}

/** A season page the results index no longer links: its path on the index's site and its start year. */
export interface ArchiveSeasonPage {
  path: string;
  startYear: number;
}

/**
 * Older Plongeon Québec season pages, found on 2026-11-16: the index links 2022-2023 on. The
 * 2011-2012 page's address has no hyphen. A path resolves against the index's URL, so a copy of the
 * index serves them too.
 */
export const ARCHIVE_SEASON_PAGES: readonly ArchiveSeasonPage[] = [
  { path: "/saison-20212022", startYear: 2021 },
  { path: "/saison-20202021", startYear: 2020 },
  { path: "/saison-20192020", startYear: 2019 },
  { path: "/saison-20182019", startYear: 2018 },
  { path: "/saison-20172018", startYear: 2017 },
  { path: "/saison-20162017", startYear: 2016 },
  { path: "/saison-20152016", startYear: 2015 },
  { path: "/saison-2014-2015", startYear: 2014 },
  { path: "/saison-20132014", startYear: 2013 },
  { path: "/saison-20122013", startYear: 2012 },
  { path: "/saison20112012", startYear: 2011 },
  { path: "/saison-20102011", startYear: 2010 },
];

export const DEFAULT_SOURCE_PAGES = [
  SEASON_INDEX_PAGE,
  "https://diving.ca/international-and-national-event-results/",
  "https://diving.ca/provincial-and-local-events/",
];

/**
 * Ontario booklets that no source page links in a way the CLI reads (federation and Diving Canada
 * uploads): the ones whose meets may publish. The deploy log checks what these went to.
 */
export const ONTARIO_BOOKLETS: readonly string[] = [
  "https://diveontario.com/wp-content/uploads/2026/04/2026-FCDC-Asprie-Invitational-London-ON.pdf",
  "https://diveontario.com/wp-content/uploads/2026/04/2025-KWDC-Phoenix-Invitational-Summary-Results.pdf",
  "https://diveontario.com/wp-content/uploads/2026/04/2025-FCDC-Aspire-Invitational-London-Results.pdf",
  "https://diveontario.com/wp-content/uploads/2022/07/20220618Aspire-Provincials-Ottawa.pdf",
  "https://diving.ca/wp-content/uploads/2022/04/tier-II-2022-KWDC-Phoenix-Invitational-Brantford-ON.pdf",
  "https://diving.ca/wp-content/uploads/2019/10/2020-ON-Spring-Provincials-Etobicoke-ON-1.pdf",
  "https://diving.ca/wp-content/uploads/2019/10/2020-NODC-ASPIRE-Results-Booklet-1.pdf",
  "https://diveontario.com/wp-content/uploads/2020/01/Forest-City-Invitational-London_-Ontario.pdf",
  "https://diveontario.com/wp-content/uploads/2019/06/2019-Ontario-Aspire-Provincials-Results-Booklet.pdf",
  "https://diveontario.com/wp-content/uploads/2019/05/2019-George-A.-Tinnerman-Aspire-Invitational.pdf",
  "https://diveontario.com/wp-content/uploads/2019/03/PHOENIX-INVITATIONAL-2019-results.pdf",
  "https://diveontario.com/wp-content/uploads/2019/03/FCDC-Invitational-2019-FCDC-Invitational-2019-1.pdf",
];

/**
 * Booklets of meets outside Ontario that no source page links in a way the CLI reads: federation,
 * club and Diving Canada uploads, and Internet Archive copies of diving.ca booklets that site has
 * removed. No Ontario booklet belongs here.
 */
const OTHER_BOOKLETS: readonly string[] = [
  // Quebec, national and international meets, and others the reader files under Quebec
  "https://diving.ca/wp-content/uploads/2025/01/2025_Winter_National_Championships_Results_Booklet.pdf",
  "https://diving.ca/wp-content/uploads/2019/10/2020-QC-Winter-Provincials-Championnat-provincial-DRAGON-junior-et-senior-Pointe-Claire-Quebec.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2019/07/2019-Canadian-Novice-Nationals-Kamloops-BC-CANADA.pdf",
  "https://divesask.ca/wp-content/uploads/2018/10/novice-nationals-may-2018-regina-saskatchewan.pdf",
  "https://web.archive.org/web/20171103123828id_/http://diving.ca/fr/images/pdf/events/2017/2017%20Summer%20Sr%20Nationals%20Toronto,%20ON.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2017/05/2017-Novice-National-Diving-Championships-Langley-BC.pdf",
  "https://web.archive.org/web/20171016230651id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20FINA%20Coupe%20Canada%20Cup%20Gatineau,%20PQ.pdf",
  "https://web.archive.org/web/20171016134204id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20Winter%20Senior%20National%20Championships%20Calgary,%20AB.pdf",
  "https://web.archive.org/web/20160722213712id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016_Speedo_Jr_Development_Nationals_Montreal_QC.pdf",
  "https://web.archive.org/web/20160722213710id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016_Summer_Sr_Nationals_OIympic_Trials_Toronto_ON.pdf",
  "https://web.archive.org/web/20160722213744id_/http://www.diving.ca/en/images/pdf/competitions/2016/atlantics%202016%20halifax%20ns%20atlantics%202016%20halifax%20ns.pdf",
  "https://web.archive.org/web/20160722213737id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20Novice%20Nationals,%20Saskatoon%20SK%202016%20Novice%20Nationals,%20Saskatoon%20Sk.pdf",
  "https://web.archive.org/web/20160722213720id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20alberta%20provincial%20championship%20results.pdf",
  "https://web.archive.org/web/20160722213644id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016_Winter_Senior_National_Championships_Saskatoon,_SK.pdf",
  "https://www.espdive.com/Documents/2015_Pan_Am_Juniors_Cuba_Results_Booklet.pdf",
  "https://web.archive.org/web/20160722231224id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20atlantic%20diving%20championships%20halifax%20ns.pdf",
  "https://web.archive.org/web/20160722231129id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20summer%20senior%20nationals%20-%20victoria.pdf",
  "https://web.archive.org/web/20160722231121id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20Canada%20Cup%20Grand%20Prix%20results.pdf",
  "https://web.archive.org/web/20160722231105id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015_winter_senior_national_championships_scarborough_on.pdf",
  "https://www.plongeon.qc.ca/s/COMP_SR_Quebec_Resultats.pdf",
  "https://web.archive.org/web/20160722231306id_/http://www.diving.ca/en/images/pdf/competitions/2014/2014_speedo_junior_development_national_championships_montreal_qc.pdf",
  "https://web.archive.org/web/20160722231259id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2014_summer_senior_national_championships_winnipeg_mb.pdf",
  "https://web.archive.org/web/20160722231251id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2014%20gillette%20coupe%20canada%20cup%20gatineau%20qc%20canada.pdf",
  "https://web.archive.org/web/20160722231246id_/http://www.diving.ca/en/images/pdf/competitions/2014/wsn/2014%20winter%20senior%20national%20championships%20saskatoon%20sk.pdf",
  "https://web.archive.org/web/20160722231541id_/http://www.diving.ca/en/images/pdf/competitions/2013/intl.nat/2013%20jeux%20canada%20games%20sherbrooke%20quebec.pdf",
  "https://www.espdive.com/Documents/2013%20speedo%20jr.%20elite%20nationals%20thunder%20bay%20on.pdf",
  "https://web.archive.org/web/20160722231524id_/http://www.diving.ca/en/images/pdf/competitions/2013/intl.nat/2013_summer_senior_nationals_quebec_qc_results.pdf",
  "https://web.archive.org/web/20160722231638id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/atlantic%20diving%20championships%20halifax%20ns.pdf",
  "https://web.archive.org/web/20160722231513id_/http://www.diving.ca/en/images/pdf/competitions/2013/intl.nat/2013%20gillette%20coupe%20canada%20cup%20gatineau%20qc.pdf",
  "https://web.archive.org/web/20160722231443id_/http://www.diving.ca/en/images/pdf/competitions/2013/intl.nat/2013_winter_senior_nationals_winnipeg_manitoba.pdf",
  "https://www.espdive.com/Documents/2012_Speedo_Junior_Nationals_Saskatoon,_SK.pdf",
  "https://www.espdive.com/Documents/2012_canadian_diving_trials_montreal.pdf",
  "https://www.espdive.com/Documents/2012tinbotravelcoupecanadacupmontrealquebec.pdf",
  "https://web.archive.org/web/20160722231701id_/http://www.diving.ca/en/images/pdf/competitions/2012/intl.nat/2011%20camo%20invitational%20montreal%20quebec.pdf",
  "https://www.espdive.com/Documents/2012_Winter_Senior_Nationals_Victoria,_B.C..pdf",
  "https://www.espdive.com/Documents/2011_Junior_Nationals.pdf",
  "https://www.espdive.com/Documents/2011_Summer_Senior_Nationals_Results_Book_Edmonton_AB.pdf",
  "https://www.espdive.com/Documents/2011_Coupe_Canada_Cup_FINA_Grand_Prix_Montreal_Quebec_Canada.pdf",
  "https://www.espdive.com/Documents/2011_Winter_Senior_National_Championships.pdf",
  "https://www.espdive.com/Documents/2010CAMO.pdf",
  "https://web.archive.org/web/20160722231700id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/summit%20meet%202013.pdf",
  "https://web.archive.org/web/20160722231827id_/http://www.diving.ca/en/images/pdf/competitions/2012/prov.loc/altantics%20results.pdf",
  "https://web.archive.org/web/20160722232032id_/http://www.diving.ca/en/images/pdf/competitions/2011/prov.loc/atlantics%20results%202011.pdf",
  // British Columbia
  "https://www.bcdiving.ca/wp-content/uploads/2021/04/2021-BC-Winter-Provincials-Virtual.pdf",
  "https://diving.ca/wp-content/uploads/2019/10/2020-Marc-LePoole-Sting-Victoria-BC.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/2020-BC-Winter-Provincial-Championships-Surrey-BC21115.pdf",
  "https://web.archive.org/web/20171016151456id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20BC%20Summer%20Provincials%20-%20Victoria.pdf",
  "https://web.archive.org/web/20171016141945id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20Marc%20LePoole%20Speedo%20Sting%20Results%20Book.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/2017-BC-Winter-Provincials-Grandview-Aquatic-Centre-Surrey-BC.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2016/04/2016-BC-Summer-Provincials-Grandview-Aquatic-Centre-Surrey-BC.pdf",
  "https://web.archive.org/web/20160722213732id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20Marc%20LePoole%20Speedo%20Sting%20Victoria,%20BC.pdf",
  "https://web.archive.org/web/20160722213726id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20BC%20Winter%20Provincials%20Victoria,%20BC.pdf",
  "https://web.archive.org/web/20160722231230id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20BC%20Summer%20Provincial%20Championships%20Victoria,%20BC.PDF",
  "https://web.archive.org/web/20160722231212id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20marc%20lepoole%20speedo%20sting%20victoria%20bc.pdf",
  "https://web.archive.org/web/20160722231207id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20BC%20Winter%20Provincials%20Vancouver,%20BC.pdf",
  "https://www.espdive.com/Documents/2014%20speedo%20jr%20elite%20nationals.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2014/06/2014_bc_summer_provincials_results_booklet.pdf",
  "https://web.archive.org/web/20160722231331id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2014_marc_lepoole_speedo_sting_results_booklet.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2014/01/2014-BC-Winter-Provincials-Vancouver-BC1.pdf",
  "https://web.archive.org/web/20160722231641id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/2013%20bc%20summer%20provincial%20championships%20victoria%20bc.pdf",
  "https://web.archive.org/web/20160722231615id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/2013%20marc%20le%20poole%20speedo%20sting%20victoria%20bc.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/1360024338051-2013-BC-Winter-Provincials-Vancouver-BC.pdf",
  "https://web.archive.org/web/20160825033622id_/http://www.diving.ca/en/images/pdf/competitions/2012/prov.loc/201220bc20summer20provincials20victoria2c20bc.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/2012-BC-Winter-Provincials-Vancouver-BC.pdf",
  "https://web.archive.org/web/20160722231803id_/http://www.diving.ca/en/images/pdf/competitions/2012/prov.loc/2012%20marc%20le%20poole%20speedo%20sting%20victoria%20bc.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/2011-BC-Winter-Provincial-Diving-Results1.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/2011-T2-BC-Winter-Provincial-Championship-Results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/f1bf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/f1cf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/f3bf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/f3cf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/m1bf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/m1cf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/m3bf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/m3cf.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2022/03/Summary-Beast.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2022/03/Summary-Beauty.pdf",
  // Alberta
  "https://diving.ca/wp-content/uploads/2019/10/2020-AB-Winter-Provincials-Calgary-FINAL-RESULT-BOOKLET.pdf",
  "https://web.archive.org/web/20171016142058id_/http://diving.ca/en/images/pdf/competitions/2017/new_2017%20alberta%20summer%20provincials%20edmonton%20ab.pdf",
  "https://web.archive.org/web/20171016115615id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20Alberta%20Winter%20Provincials%20Calgary,%20Alberta%20Repsol%20Centre.pdf",
  "https://web.archive.org/web/20160722213749id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20alberta%20summer%20provincials%20edmonton.pdf",
  "https://web.archive.org/web/20160722231218id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20alberta%20summer%20provincials%20calgary%20talisman%20centre.pdf",
  "https://web.archive.org/web/20160722231201id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20Alberta%20Winter%20Provincials%20Edmonton,%20AlbertaW.pdf",
  "https://www.espdive.com/Documents/2014%20Sleigh%20Bell%20Tier%20II%20Edmonton,%20Alberta.pdf",
  "https://web.archive.org/web/20160722231423id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/alberta%20summer%20provincials%20edmonton%20alberta.pdf",
  "https://www.espdive.com/Documents/2014%20Alberta%20Spring%20Provincials%20Edmonton,%20Alberta.pdf",
  "https://web.archive.org/web/20160722231338id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2014%20alberta%20winter%20provincials%20calgary%20ab.pdf",
  "https://web.archive.org/web/20160722231611id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/2013%20alberta%20spring%20provincial%20championships.%20edmonton%20alberta-w.pdf",
  "https://web.archive.org/web/20160722231559id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/2013%20alberta%20winter%20provincial%20championships.%20edmonton%20alberta.pdf",
  "https://www.espdive.com/Documents/2012%20Tier%20II%20Sleigh%20Bell%20Invitational.pdf",
  "https://www.espdive.com/Documents/Tier%20II%20Summer%20Invitational.pdf",
  "https://www.espdive.com/Documents/2012%20Alberta%20Summer%20Provincial%20Results.pdf",
  "https://www.espdive.com/Documents/2012%20Alberta%20Winter%20Provincial%20Results.pdf",
  "https://www.espdive.com/Documents/2012%20Alberta%20Age%20Group%20Provincial%20Results.pdf",
  "https://www.espdive.com/Documents/2011%20Tier%20II%20Sleigh%20Bell%20Invitational%20Edmonton,%20Alberta.pdf",
  "https://www.espdive.com/Documents/Alberta%20Senior%20Provincials%20Edmonton,%20Alberta.pdf",
  "https://www.espdive.com/Documents/2011%20Alberta%20Summer%20Provincials%20Edmonton,%20AB..pdf",
  "https://www.espdive.com/Documents/2011%20Alberta%20Winter%20Provincials.pdf",
  "https://web.archive.org/web/20160722231659id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/ab%20summer%20provincial.pdf",
  // Saskatchewan
  "https://diving.ca/wp-content/uploads/2019/10/2020-SK-Winter-Provincials-Regina-SK.pdf",
  "https://web.archive.org/web/20171016124642id_/http://diving.ca/en/images/pdf/competitions/2017/toon%20town%20western%20classic%20saskatoon%20toon%20town%20western%20classic%20saskatoon.pdf",
  "https://web.archive.org/web/20171016141123id_/http://diving.ca/en/images/pdf/competitions/2017/sk%20provincials%20regina%20sk.pdf",
  "https://web.archive.org/web/20160722213740id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20Western%20Canadian%20Diving%20Championships%20May%202016%20Regina,%20Saskatchewan.pdf",
  "https://divesask.ca/wp-content/uploads/2015/12/2016-sask-provincial-championships-regina-sk.pdf",
  "https://divesask.ca/wp-content/uploads/2014/12/2014_15-sk-provincials-regina-sk.pdf",
  "https://web.archive.org/web/20160722231346id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/western%20cdn%20diving%20championships%202014%20regina%20sk%20regina%20sask.pdf",
  "https://web.archive.org/web/20160722231320id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2013%20sk%20provincials%20saskatoon%20.pdf",
  "https://www.espdive.com/Documents/2013_Speedo_Junior_Development_Nationals_Saskatoon_SK.pdf",
  "https://web.archive.org/web/20160722231626id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/toon%20town%20western%20classic%20saskatoon%20saskatchewan.pdf",
  "https://web.archive.org/web/20160722231553id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/skwinterprovincials-reginask.pdf",
  "https://www.espdive.com/Documents/Western%20Canadian%20Diving%20Championships%20Regina%20Sask.pdf",
  "https://web.archive.org/web/20160722231217id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20Saskatoon%20Western%20Canadians.pdf",
  "https://web.archive.org/web/20160722231954id_/http://www.diving.ca/en/images/pdf/competitions/2011/prov.loc/2010%20regina%20invitational.pdf",
  "https://www.espdive.com/Documents/Toon%20Town%20Results%202011.pdf",
  // Manitoba
  "https://web.archive.org/web/20171016115125id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20Manitoba%20Provincials%20Winnipeg,%20Manitoba.pdf",
  "https://web.archive.org/web/20171016133032id_/http://diving.ca/en/images/pdf/competitions/2017/2017%20vaughn%20baird%20polar%20bear%20classic%20winnipeg%20manitoba.pdf",
  "https://web.archive.org/web/20160722213758id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20Manitoba%20Provincials%20Winnipeg%20Manitoba.pdf",
  "https://web.archive.org/web/20160722213724id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20vaughn%20baird%20polar%20bear%20classic%20winnipeg%20manitoba.pdf",
  "https://web.archive.org/web/20160722231235id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20manitoba%20provincials%20winnipeg%20manitoba.pdf",
  "https://web.archive.org/web/20160722231205id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/2015%20Vaughn%20Baird%20Polar%20Bear%20Classic%20Winnipeg,%20Manitoba.pdf",
  "https://web.archive.org/web/20160722231427id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2014%20manitoba%20provincials%20winnipeg%20manitoba.pdf",
  "https://web.archive.org/web/20160722231329id_/http://www.diving.ca/en/images/pdf/competitions/2014/Results/2014%20vaughn%20baird%20polar%20bear%20classic%20winnipeg%20manitoba.pdf",
  "https://web.archive.org/web/20160722231643id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/2013%20manitoba%20provincials%20winnipeg%20manitoba.pdf",
  "https://web.archive.org/web/20160722231602id_/http://www.diving.ca/en/images/pdf/competitions/2013/Prov.Loc/polar%20bear%202013.pdf",
  "https://web.archive.org/web/20160722231845id_/http://www.diving.ca/en/images/pdf/competitions/2012/prov.loc/2012%20manitoba%20provincial%20championships%20winnipeg%20manitoba.pdf",
  "https://www.espdive.com/Documents/2011%20Polar%20Bear%20results.pdf",
  "https://web.archive.org/web/20160722231800id_/http://www.diving.ca/en/images/pdf/competitions/2012/prov.loc/2012%20polar%20bear%20results.pdf",
  // Newfoundland and Labrador
  "https://web.archive.org/web/20171103140041id_/http://diving.ca/fr/images/pdf/events/2017/NL%20Provincials%202017,%20St.%20Johns%20.pdf",
  "https://web.archive.org/web/20160722213800id_/http://www.diving.ca/en/images/pdf/competitions/2016/2016%20NL%20Provincials%20Tier%201_2%20Competition.pdf",
  "https://web.archive.org/web/20160722231242id_/http://www.diving.ca/en/images/pdf/competitions/2015/Results/newfoundland%20provincials%202015%20st.%20johns%20nl%20competition%20location.pdf",
  "https://web.archive.org/web/20160722231811id_/http://www.diving.ca/en/images/pdf/competitions/2012/prov.loc/nl%20prov%20results.pdf",
  "https://web.archive.org/web/20160722232026id_/http://www.diving.ca/en/images/pdf/competitions/2011/prov.loc/2011_newfoundland_provincials_results.pdf",
];

/**
 * Hand-made result lists and workbooks of BC Diving, and one Quebec summary by rounds, that no
 * results page links. They print no venue, so their meets wait for the owner.
 */
const RESULT_LISTS: readonly string[] = [
  "https://www.bcdiving.ca/wp-content/uploads/2026/01/Candy-Cane-2025-Results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2024/04/2024BEVBOYSFINALRESULTS.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2025/02/2024-Candy-Cane-Registration-and-Schedule-Results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2024/07/Irene-MacDonald-LTDMasters-results-2024.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2024/01/Copy-of-BEVBOYSFINALRESULTS-1.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2024/01/Candy-Cane-2023-Results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2021/08/Irene-Novice-results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2021/04/SPRING-KICKOFF-FINAL-RESULTS.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2021/03/Virtual-Candy-Cane-2020-Results.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2020/02/2020-Novice-Masters.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2019/07/2019-Irene-MacDonald-Results-LTD.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2018/04/Copy-of-RIPTECH_FIESTA_MAY_12_2018_RESULTS.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2018/06/Irene-MacDonald-Masters-2018-Masters.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2018/01/Copy-of-Riptech_Results_Dec_2.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Irene-MacDonald-Memorial-2017.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2018/01/2017-BC-Games-trials-Results.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/2016-Irene-MacDonald-Memorial-Results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2015/02/2015-BCWP-Tier-2-results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Results-2015iDiveSpringInvReg.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2015/05/Riptech-results-2015.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/2015-IMac-Results-Tier-2.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Candy-Cane-Meet-Registration-with-fees.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2014/07/Kamloops-2014-results.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2014/06/2014-BC-Winter-Provincials-Tier-2-results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2014/07/Irene-Mac-Tier-2-Masters-2014.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2014/07/Irene-Mac-T3-results-2014.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Riptech-Dive-Club-meet-results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Irene-Mac-Results-2012-Masters.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/WRTiermeetresults2012T2.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Copyof2012BCWinterProvincialsTier-2-results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Cdn-Masters2011-results.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/CANDY-CANE-RESULTS.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/CandyCaneTiermeetresults11.pdf",
  "https://www.bcdiving.ca/wp-content/uploads/2017/05/Riptech-Fiesta-Results.xlsx",
  "https://www.bcdiving.ca/wp-content/uploads/2010/10/Riptech-Invitational-Nov-21.xlsx",
  "https://www.plongeon.qc.ca/s/CAMO-Invitation.pdf",
];

/**
 * Booklets of seasons before 2010-11, of national meets and meets outside Ontario: Internet Archive
 * copies and club uploads. Their meets never publish by themselves. A pass reads them after the newer listed ones.
 */
const OLDER_BOOKLETS: readonly string[] = [
  "https://web.archive.org/web/20160722232426id_/http://www.diving.ca/en/images/pdf/competitions/2008/prov.loc/quebec%20provincials%20camo%20february%202008.pdf",
  "https://web.archive.org/web/20160722232525id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/quebec%20provincials%20dec%202006%20camo%20detailed.pdf",
  "https://web.archive.org/web/20060602071129id_/http://www.bcdiving.ca/pdf/Tier2Provincials202006Results.pdf",
  "https://web.archive.org/web/20160722232316id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/2009%20nl%20provincial%20diving%20championships%20st.johns%20feb%2020-22%202009.pdf",
  "https://web.archive.org/web/20160722232135id_/http://www.diving.ca/en/images/pdf/competitions/2010/2010_summer_senior_nationals_saskatoon_sk.pdf",
  "https://web.archive.org/web/20160722232115id_/http://www.diving.ca/en/images/pdf/competitions/2010/coupe%20canada%20cup%202010%20montreal%20quebec%20canada.pdf",
  "https://web.archive.org/web/20100508184025id_/http://www.diving.ca:80/pdf/competition/2010/Championnat%20Provincial%20Espoir%20Blainville%20-%20l%27Envol%2010-11%20avril%202010.pdf",
  "https://web.archive.org/web/20100508181359id_/http://www.diving.ca:80/pdf/competition/2010/2010%20NL%20Provincials,%20St.%20John%27s,%20NL%20Competition,%20Location.pdf",
  "https://web.archive.org/web/20100508184040id_/http://www.diving.ca:80/pdf/competition/2010/QC%20Sr%20Jr%20Provincials%20February%20Group%201.pdf",
  "https://web.archive.org/web/20160722232039id_/http://www.diving.ca/en/images/pdf/competitions/2010/2010%20winter%20senior%20national%20championships%20toronto%20ontario.pdf",
  "https://www.espdive.com/Documents/2010PBC.pdf",
  "https://www.espdive.com/Documents/2010SS.pdf",
  "https://www.espdive.com/Documents/2010ASP.pdf",
  "https://www.espdive.com/Documents/2010AWP.pdf",
  "https://www.espdive.com/Documents/2010WCC.pdf",
  "https://web.archive.org/web/20160722232205id_/http://www.diving.ca/en/images/pdf/competitions/2010/prov.loc/2009%20quebec%20sr%20qualifer%20dec.pdf",
  "https://web.archive.org/web/20160722232035id_/http://www.diving.ca/en/images/pdf/competitions/2010/2009%20camo%20invitation%20montreal%20quebec.pdf",
  "https://web.archive.org/web/20160722232256id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009%20canada%20games%20results.pdf",
  "https://web.archive.org/web/20160722232250id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009%20speedo%20jr%20national%20diving%20championships%20victoria%20jul%209-122009.pdf",
  "https://web.archive.org/web/20160722232241id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009_summer_senior_nationals_result.pdf",
  "https://web.archive.org/web/20160722232233id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009_world_championship_trials_results_book.pdf",
  "https://web.archive.org/web/20160722232231id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009_coupe_canada_cup_results.pdf",
  "https://web.archive.org/web/20160722232319id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/2009%20qc%20provincial%20diving%20championships%20quebec%20mar6-82009.pdf",
  "https://web.archive.org/web/20160722232259id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009%20uana%20pan%20american%20junior%20championships%20results%20booklet.pdf",
  "https://web.archive.org/web/20160722232216id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009_winter_senior_nationals_result.pdf",
  "https://web.archive.org/web/20160825034057id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/2009%20bc%20winter%20provincial%20diving%20results%20booklet.pdf",
  "https://web.archive.org/web/20160825034101id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/2009%20marc%20le%20poole%20speedo%20sting%20victoria%20feb%205-82009.pdf",
  "https://web.archive.org/web/20160825034105id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/2009%20ab%20provincial%20diving%20championships%20edmonton%20feb27-mar012009.pdf",
  "https://web.archive.org/web/20160825034059id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/polar_bear_invitational_winnipeg_jan16-182009.pdf",
  "https://web.archive.org/web/20120905221300id_/http://www.plongeon.qc.ca/files/content/resultats/2010/Espoir_Terrebonne_Novembre_2009.pdf",
  "https://web.archive.org/web/20091024180605id_/http://www.bcdiving.ca/pdf/2009BCProvincialDivingChampionshipsandCanadaGamesTrialsVictoriaJun5-7,2009.pdf",
  "https://web.archive.org/web/20160722232238id_/http://www.diving.ca/en/images/pdf/competitions/2009/intl.nat/2009%20tier%20ii%20championships.pdf",
  "https://web.archive.org/web/20080812231924id_/http://www.diving.ca/pdf/competition/2008/2008%20Quebec%20Provincials%20June%20Group%201%20detailed.pdf",
  "https://web.archive.org/web/20080812231940id_/http://www.diving.ca/pdf/competition/2008/Quebec%20Provincials%20Pointe%20Claire%20May%202008.pdf",
  "https://web.archive.org/web/20160722232340id_/http://www.diving.ca/en/images/pdf/competitions/2008/intl.nat/2008_coupe_canada_cup_results.pdf",
  "https://web.archive.org/web/20160825034218id_/http://www.diving.ca/en/images/pdf/competitions/2008/prov.loc/2008_sting.pdf",
  "https://web.archive.org/web/20160722232403id_/http://www.diving.ca/en/images/pdf/competitions/2008/intl.nat/2008_jr_nationals_results_book.pdf",
  "https://web.archive.org/web/20160825034216id_/http://www.diving.ca/en/images/pdf/competitions/2008/prov.loc/2008%20polar%20bear%20detailed.pdf",
  "https://web.archive.org/web/20160825034052id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/2008_dive_calgary_electric_results_book.pdf",
  "https://web.archive.org/web/20160722232333id_/http://www.diving.ca/en/images/pdf/competitions/2008/intl.nat/2008_winter_senior_nationals_result.pdf",
  "https://web.archive.org/web/20080812231908id_/http://www.diving.ca/pdf/competition/2008/2008_BC_Winter_Provincials.pdf",
  "https://web.archive.org/web/20160722232359id_/http://www.diving.ca/en/images/pdf/competitions/2008/intl.nat/2008_olympic_trials_result.pdf",
  "https://web.archive.org/web/20160722232438id_/http://www.diving.ca/en/images/pdf/competitions/2008/prov.loc/2008%20nl%20provincials%20detailed.pdf",
  "https://web.archive.org/web/20160722232308id_/http://www.diving.ca/en/images/pdf/competitions/2009/prov.loc/championnat%20provincial%20jr-sr%20montreal%20dec.2008.pdf",
  "https://web.archive.org/web/20160825034228id_/http://www.diving.ca/en/images/pdf/competitions/2008/prov.loc/alberta%20winter%20prov.pdf",
  "https://web.archive.org/web/20140912111128id_/http://www.plongeon.qc.ca:80/files/content/resultats/2008/Jeux_Montreal_2008.pdf",
  "https://web.archive.org/web/20160722232415id_/http://www.diving.ca/en/images/pdf/competitions/2008/prov.loc/quebec%20provincials%20dec%202007%20detailed.pdf",
  "https://web.archive.org/web/20160722232325id_/http://www.diving.ca/en/images/pdf/competitions/2008/intl.nat/2007_camo_invitational_results_book.pdf",
  "https://web.archive.org/web/20071026015311id_/http://www.diving.ca/pdf/competition/2007/Quebec%20Provincials%20May%202007%20detailed.pdf",
  "https://web.archive.org/web/20160825034411id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007_sting%20detailed.pdf",
  "https://web.archive.org/web/20160722232536id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20pointe%20claire%20provincials%20detailed.pdf",
  "https://web.archive.org/web/20160722232442id_/http://www.diving.ca/en/images/pdf/competitions/2007/intl.nat/2007_winter_senior_nationals_results.pdf",
  "https://web.archive.org/web/20160722232503id_/http://www.diving.ca/en/images/pdf/competitions/2007/intl.nat/2007_jr_nationals_results_book.pdf",
  "https://web.archive.org/web/20160825034441id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20alberta%20summer%20provincials.pdf",
  "https://web.archive.org/web/20160722232542id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20quebec%20provincials%20camo%20june%20detailed.pdf",
  "https://web.archive.org/web/20160825034423id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/alberta%20winter%20provincials%20detailed.pdf",
  "https://web.archive.org/web/20160825034430id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20toon%20town%20classic%20detailed.pdf",
  "https://web.archive.org/web/20160825034408id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20polar%20bear%20results%20detailed.pdf",
  "https://web.archive.org/web/20160825034448id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20bc%20summer%20provincials%20detailed.pdf",
  "https://web.archive.org/web/20160722232452id_/http://www.diving.ca/en/images/pdf/competitions/2007/intl.nat/2007_coupe_canada_cup_results_booklet.pdf",
  "https://web.archive.org/web/20160825034500id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/western%20canadians%20detailed.pdf",
  "https://web.archive.org/web/20160722232506id_/http://www.diving.ca/en/images/pdf/competitions/2007/intl.nat/2007_summer_senior_nationals_results.pdf",
  "https://web.archive.org/web/20160722232450id_/http://www.diving.ca/en/images/pdf/competitions/2007/intl.nat/2007_pan_american_trials_results_booklet.pdf",
  "https://web.archive.org/web/20160825034400id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/alberta%20wcsg%20trials%20%20sr%20qualifier%20detailed.pdf",
  "https://web.archive.org/web/20160825034417id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2007%20bc%20provincials%20march%20vancouver.pdf",
  "https://web.archive.org/web/20160722232535id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/nl%20provincials.pdf",
  "https://web.archive.org/web/20160722232853id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20qc%20prov%20mai%20detailed.pdf",
  "https://web.archive.org/web/20160722232556id_/http://www.diving.ca/en/images/pdf/competitions/2006/intl.nat/2006_winter_senior_nationals_results.pdf",
  "https://web.archive.org/web/20160722232522id_/http://www.diving.ca/en/images/pdf/competitions/2007/prov.loc/2006_camo_invitational_results_book.pdf",
  "https://web.archive.org/web/20160722232823id_/http://www.diving.ca/en/images/pdf/competitions/2006/intl.nat/2006_jr_nationals_results_book.pdf",
  "https://web.archive.org/web/20160825034617id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006_alberta_summer_prov_results_bookw2.pdf",
  "https://web.archive.org/web/20160722232844id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20quebec%20march%20provincials.pdf",
  "https://web.archive.org/web/20160825034558id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20sting%20results%20book.pdf",
  "https://web.archive.org/web/20071024065104id_/http://www.diving.ca/pdf/competition/2006/2006%20CAMO%20Provincials.pdf",
  "https://web.archive.org/web/20160825034612id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20western%20canadian.pdf",
  "https://web.archive.org/web/20160825034602id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20alberta%20winter%20provincials.pdf",
  "https://web.archive.org/web/20160722232821id_/http://www.diving.ca/en/images/pdf/competitions/2006/intl.nat/2006_summer_senior_nationals_results1.pdf",
  "https://web.archive.org/web/20160722232609id_/http://www.diving.ca/en/images/pdf/competitions/2006/intl.nat/2006_coupe_canada_cup_results_book1.pdf",
  "https://web.archive.org/web/20160825034623id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20bc%20summer%20provincials.pdf",
  "https://web.archive.org/web/20160825034629id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20prairie%20diving%20championships.pdf",
  "https://web.archive.org/web/20160825034600id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20bc%20winter%20junior%20provincials%20results.pdf",
  "https://web.archive.org/web/20160825034546id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20alberta%20winter%20senior%20resultsw.pdf",
  "https://web.archive.org/web/20160722232838id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/2006%20nf%20provincials.pdf",
  "https://web.archive.org/web/20160722232832id_/http://www.diving.ca/en/images/pdf/competitions/2006/prov.loc/championnat_philippe_comtois_dec_2005.pdf",
  "https://web.archive.org/web/20160722233044id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005_camo_invitational_results_book.pdf",
  "https://web.archive.org/web/20160722232950id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005worldmasters.pdf",
  "https://web.archive.org/web/20160722232937id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005_jr_nationals_results_book.pdf",
  "https://web.archive.org/web/20160722232959id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005philcomtois.pdf",
  "https://web.archive.org/web/20160722233011id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/quebec%20prov%20april.pdf",
  "https://web.archive.org/web/20160825034720id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005polarbear.pdf",
  "https://web.archive.org/web/20160722232928id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005_canada_us_challenge.pdf",
  "https://web.archive.org/web/20160825034835id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005%20alberta%20summer%20provincials.pdf",
  "https://web.archive.org/web/20160722233036id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/quebec%20prov%20june.pdf",
  "https://web.archive.org/web/20160825034734id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005_western_canadian_championships_regina_sk.pdf",
  "https://web.archive.org/web/20160825034727id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005%20alberta%20winter%20provincials.pdf",
  "https://web.archive.org/web/20160722232930id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005_summer_senior_nationals_results.pdf",
  "https://web.archive.org/web/20160722232919id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005%20winter%20senior%20nationals%20results%20book.pdf",
  "https://web.archive.org/web/20160722232952id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005_jeux_canada_games.pdf",
  "https://web.archive.org/web/20060602070940id_/http://www.bcdiving.ca/pdf/2005%20BC%20Summer%20Provincials%20Results%20Book.pdf",
  "https://web.archive.org/web/20160722232924id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005_coupe_canada_cup.pdf",
  "https://web.archive.org/web/20160825034849id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005%20sask%20provincials.pdf",
  "https://web.archive.org/web/20160825034847id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005%20manitoba%20provincials.pdf",
  "https://web.archive.org/web/20160825034856id_/http://www.diving.ca/en/images/pdf/competitions/2005/prov.loc/2005manitobaprovincialsdec.pdf",
  "https://web.archive.org/web/20160722233107id_/http://www.diving.ca/en/images/pdf/competitions/2004/intl.nat/2004jrnationals.pdf",
  "https://web.archive.org/web/20160722233118id_/http://www.diving.ca/en/images/pdf/competitions/2004/prov.loc/2004camoinvitational.pdf",
  "https://web.archive.org/web/20160722233057id_/http://www.diving.ca/en/images/pdf/competitions/2004/intl.nat/2004wsnresults.pdf",
  "https://web.archive.org/web/20040712225556id_/http://www.diving.ca:80/pdf/2004BCSummerResults.pdf",
  "https://web.archive.org/web/20160722233100id_/http://www.diving.ca/en/images/pdf/competitions/2004/intl.nat/2004coupecanadacup.pdf",
  "https://web.archive.org/web/20160722233105id_/http://www.diving.ca/en/images/pdf/competitions/2004/intl.nat/2004%20olympic%20trials%20results%20booklet.pdf",
  "https://web.archive.org/web/20160722233208id_/http://www.diving.ca/en/images/pdf/competitions/2003/intl.nat/2003jrnationalsdetailed.pdf",
  "https://web.archive.org/web/20160722233219id_/http://www.diving.ca/en/images/pdf/competitions/2003/prov.loc/2003camodetailedresults.pdf",
  "https://web.archive.org/web/20160722233201id_/http://www.diving.ca/en/images/pdf/competitions/2003/intl.nat/2003summerdetail.pdf",
];

/**
 * Internet Archive copies of provincial, national and international result lists and summaries by
 * rounds, back to 1996-97, none of an Ontario meet and none of a meet `DPC_MEETS` holds with its
 * dives. A pass reads them after the booklets, so those get the time for archived copies first.
 */
const ARCHIVED_LISTS: readonly string[] = [
  "https://web.archive.org/web/20060108031232id_/http://www.bcdiving.ca/pdf/2005%20Kamloops%20Invitational.pdf",
  "https://web.archive.org/web/20160722232956id_/http://www.diving.ca/en/images/pdf/competitions/2005/intl.nat/2005_jr_panams.pdf",
  "https://web.archive.org/web/20160722233204id_/http://www.diving.ca/en/images/pdf/competitions/2003/intl.nat/gpsuperfinal2003.pdf",
  "https://web.archive.org/web/20160722233148id_/http://www.diving.ca/en/images/pdf/competitions/2003/intl.nat/gpitaly2003.pdf",
  "https://web.archive.org/web/20160825035121id_/http://www.diving.ca/en/images/pdf/competitions/2003/prov.loc/2003bcsummerchamp.pdf",
  "https://web.archive.org/web/20160722233145id_/http://www.diving.ca/en/images/pdf/competitions/2003/intl.nat/canada-us-challenge2003.pdf",
  "https://web.archive.org/web/20030803094537id_/http://diving.ca:80/new_layout/competitions/2003/national/2003winter.pdf",
  "https://web.archive.org/web/20160722233217id_/http://www.diving.ca/en/images/pdf/competitions/2003/intl.nat/junior%20pan%20am%20games%202003.pdf",
  "https://web.archive.org/web/20160722233231id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/xian%20city2002.pdf",
  "https://web.archive.org/web/20160722233228id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/montreal2002.pdf",
  "https://web.archive.org/web/20160722233222id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/rostock2002.pdf",
  "https://web.archive.org/web/20160722233221id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/southport2002.pdf",
  "https://web.archive.org/web/20160722233235id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/2002%20speedo%20junior%20nationals.pdf",
  "https://web.archive.org/web/20160825035151id_/http://www.diving.ca/en/images/pdf/competitions/2002/prov.loc/2002stingresults.pdf",
  "https://web.archive.org/web/20160722233233id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/2002%20summer%20senior%20national%20championships.pdf",
  "https://web.archive.org/web/20160722233225id_/http://www.diving.ca/en/images/pdf/competitions/2002/intl.nat/2002%20winter%20senior%20national%20championships.pdf",
  "https://web.archive.org/web/20160722233242id_/http://www.diving.ca/en/images/pdf/competitions/2002/prov.loc/championnatprovincialjuniorexocetwomen.pdf",
  "https://web.archive.org/web/20030829033048id_/http://www.diving.ca:80/francais/new_layout/competitions/2002/international/Can-US.pdf",
  "https://web.archive.org/web/20160722233241id_/http://www.diving.ca/en/images/pdf/competitions/2002/prov.loc/championnatprovincialjuniorexocetmen.pdf",
  "https://web.archive.org/web/20160722233326id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/xii-junior-diving-championships-1999.pdf",
  "https://web.archive.org/web/20160722233321id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/comunidad-de-madrid-1999.pdf",
  "https://web.archive.org/web/20160722233318id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/torneo-internacional-de-clavados-1999.pdf",
  "https://web.archive.org/web/20160722233317id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/finausa-diving-grand-prix-1999.pdf",
  "https://web.archive.org/web/20160722233319id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/hong-kong-international-1999.pdf",
  "https://web.archive.org/web/20160722233310id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/canon-xi-fina-diving-world-cup-1999.pdf",
  "https://web.archive.org/web/20160722233311id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/fina-southern-cross-diving-grand-prix-1999.pdf",
  "https://web.archive.org/web/20160722233320id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/international-youth-diving-meet-germany-1999.pdf",
  "https://web.archive.org/web/20160722233315id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/spring-swallows-russia-1999.pdf",
  "https://web.archive.org/web/20160722233325id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/international-de-roma-italy-1999.pdf",
  "https://web.archive.org/web/20160722233314id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/international-springertag-1999.pdf",
  "https://web.archive.org/web/20160722233316id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/canada-cupfina-diving-1999.pdf",
  "https://web.archive.org/web/20160722233319id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/great-britain-international-1999.pdf",
  "https://web.archive.org/web/20160722233326id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/xiii-pan-american-games-1999.pdf",
  "https://web.archive.org/web/20160722233327id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/2nd-fina-diving-grand-prix-super-final-1999.pdf",
  "https://web.archive.org/web/20160722233323id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/fina-diving-grand-prix-swedish-cup-1999.pdf",
  "https://web.archive.org/web/20160722233324id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/1999-volksbank-diving-grand-prix-results-austria.pdf",
  "https://web.archive.org/web/20160722233329id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/international-springertag-1998.pdf",
  "https://web.archive.org/web/20160722233332id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/xii-can-am-mex-age-group-championships-1998.pdf",
  "https://web.archive.org/web/20160722233328id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/viiith-fina-world-aquatic-championship-1998.pdf",
  "https://web.archive.org/web/20160722233330id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/international-youth-diving-meet-germany-1998.pdf",
  "https://web.archive.org/web/20160722233330id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/hungarian-diving-grand-prix-1998.pdf",
  "https://web.archive.org/web/20160722233331id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/volksbank-diving-grand-prix-1998.pdf",
  "https://web.archive.org/web/20160722233335id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/international-youth-diving-meet-1997.pdf",
  "https://web.archive.org/web/20160722233333id_/http://www.diving.ca/en/images/pdf/competitions/1999-1997/husky-canada-cup-1997.pdf",
  "https://web.archive.org/web/20160722233256id_/http://www.diving.ca/en/images/pdf/competitions/2000/2000australiagp.pdf",
  "https://web.archive.org/web/20160722233259id_/http://www.diving.ca/en/images/pdf/competitions/2000/2000russiagp.pdf",
  "https://web.archive.org/web/20160722233305id_/http://www.diving.ca/en/images/pdf/competitions/2000/2000austriagp.pdf",
  "https://web.archive.org/web/20160722233308id_/http://www.diving.ca/en/images/pdf/competitions/2000/2000italygp.pdf",
  "https://web.archive.org/web/20160722233249id_/http://www.diving.ca/en/images/pdf/competitions/2001/2001usagp.pdf",
  "https://web.archive.org/web/20160722233251id_/http://www.diving.ca/en/images/pdf/competitions/2001/2001chinagp.pdf",
  "https://web.archive.org/web/20160723001618id_/http://www.diving.ca/fr/images/pdf/events/archives/2001camoinvitational.pdf",
  "https://web.archive.org/web/20160722233134id_/http://www.diving.ca/en/images/pdf/competitions/2003/2003germanygp.pdf",
  "https://web.archive.org/web/20160722233138id_/http://www.diving.ca/en/images/pdf/competitions/2003/2003spaingp.pdf",
  "https://web.archive.org/web/20160722233056id_/http://www.diving.ca/en/images/pdf/competitions/2004/2004spaingp.pdf",
  "https://web.archive.org/web/20160722233059id_/http://www.diving.ca/en/images/pdf/competitions/2004/2004chinagp.pdf",
  "https://web.archive.org/web/20160722233104id_/http://www.diving.ca/en/images/pdf/competitions/2004/2004italygp.pdf",
  "https://web.archive.org/web/20160722232912id_/http://www.diving.ca/en/images/pdf/competitions/2005/2005germanygp.pdf",
  "https://web.archive.org/web/20160722232918id_/http://www.diving.ca/en/images/pdf/competitions/2005/2005spaingp.pdf",
  "https://web.archive.org/web/20160722232921id_/http://www.diving.ca/en/images/pdf/competitions/2005/2005chinagp.pdf",
  "https://web.archive.org/web/20160722232559id_/http://www.diving.ca/en/images/pdf/competitions/2006/2006australiagp.pdf",
  "https://web.archive.org/web/20160722232600id_/http://www.diving.ca/en/images/pdf/competitions/2006/2006germanygp.pdf",
  "https://web.archive.org/web/20160722232601id_/http://www.diving.ca/en/images/pdf/competitions/2006/2006russiagp.pdf",
  "https://web.archive.org/web/20160722232608id_/http://www.diving.ca/en/images/pdf/competitions/2006/2006chinagp.pdf",
  "https://web.archive.org/web/20160722232817id_/http://www.diving.ca/en/images/pdf/competitions/2006/2006italygp.pdf",
  "https://web.archive.org/web/20160722232218id_/http://www.diving.ca/en/images/pdf/competitions/2009/2009chinagp.pdf",
  "https://web.archive.org/web/20160722232223id_/http://www.diving.ca/en/images/pdf/competitions/2009/2009qatarworldseries.pdf",
  "https://web.archive.org/web/20160722232224id_/http://www.diving.ca/en/images/pdf/competitions/2009/2009chinaworldseries.pdf",
  "https://web.archive.org/web/20160722232230id_/http://www.diving.ca/en/images/pdf/competitions/2009/2009mexicows.pdf",
  "https://web.archive.org/web/20160722232232id_/http://www.diving.ca/en/images/pdf/competitions/2009/2009usagp.pdf",
];

/**
 * Linked files that are never read: each prints results another file gives, which would be stored a
 * second time as another meet.
 */
export const REPEATED_FILES: readonly string[] = [
  // The sheet of the 2025 Capitale-Nationale and Chaudière-Appalaches finals and their delegations;
  // `Livret-resultats-FRJQ-CN-CA-2025.pdf` is that meet.
  "https://www.plongeon.qc.ca/s/Tableau-des-resultats-et-delegations-2026.xlsx",
];

/**
 * Every booklet listed by its address. A run over the default source pages reads them after those
 * pages' links, in this order. A listed address may be downloaded whatever its host; its host is
 * not a source host.
 */
export const LISTED_BOOKLETS: readonly string[] = [
  ...ONTARIO_BOOKLETS,
  ...OTHER_BOOKLETS,
  ...RESULT_LISTS,
  ...OLDER_BOOKLETS,
  ...ARCHIVED_LISTS,
];
