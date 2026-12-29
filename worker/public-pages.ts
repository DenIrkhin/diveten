// DiveTen's two public pages: the privacy policy and support, for the App Store listing and App
// Review. The Worker answers them before any Access check (worker/index.ts), so they show no
// results data. French first, then English on the same URL; inline CSS, no script, no outside asset.
// In open mode (open-mode.ts) their text describes a site read without a sign-in.

export type PublicPagePath = "/privacy" | "/support";

/** The one contact address on both pages. */
const CONTACT_EMAIL = "support@i-den.click";
const CONTACT = `<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>`;

/** DiveTen on the Canadian App Store: Safari's app banner and the links on /support and Settings. */
const APP_STORE_ID = "6835265959";
export const APP_STORE_URL = `https://apps.apple.com/ca/app/diveten/id${APP_STORE_ID}`;
/** Safari on iPhone shows Apple's own banner for the app, with Get or Open. */
export const APP_STORE_BANNER_META = `<meta name="apple-itunes-app" content="app-id=${APP_STORE_ID}">`;

const PUBLIC_PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const STYLE = `
:root{color-scheme:light dark;--bg:#ffffff;--border:#e2e8f0;--text:#0f172a;--muted:#5b6b82;--link:#0369a1;--link-hover:#0284c7;--focus:#67e8f9}
@media (prefers-color-scheme:dark){:root{--bg:#0f172a;--border:#334155;--text:#f1f5f9;--muted:#94a3b8;--link:#38bdf8;--link-hover:#7dd3fc}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.5}
body{padding:16px}
@media (min-width:640px){body{padding:24px}}
header,main,footer{max-width:42rem;margin:0 auto}
a{color:var(--link)}
a:hover{color:var(--link-hover)}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.brand{display:inline-flex;align-items:center;gap:8px;color:var(--text);font-weight:700;text-decoration:none}
h1,.lang-title{font-size:1.45rem;line-height:1.25;margin:24px 0 4px;overflow-wrap:break-word}
h2{font-size:1.2rem;line-height:1.3;margin:24px 0 8px;overflow-wrap:break-word}
h3{font-size:1.05rem;line-height:1.3;margin:20px 0 8px;overflow-wrap:break-word}
.meta{color:var(--muted);font-size:.9rem;margin:4px 0 16px}
li{margin:4px 0}
dt{font-weight:600;margin-top:12px}
dd{margin:4px 0 0}
#en{margin-top:40px;padding-top:24px;border-top:1px solid var(--border)}
footer{margin-top:40px;padding-top:16px;border-top:1px solid var(--border);color:var(--muted);font-size:.9rem}
`;

const MARK =
  '<svg viewBox="0 0 64 64" width="32" height="32" aria-hidden="true" focusable="false"><rect width="64" height="64" rx="14" fill="#0c4a6e"/><text x="32" y="33" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="700" letter-spacing="-1">10</text></svg>';

const privacyFr = (open: boolean) => `<h1>Politique de confidentialité</h1>
<p class="meta">Mise à jour le 29&nbsp;décembre 2026 · <a href="#en">English</a></p>
<p>DiveTen présente les résultats publiés des compétitions de plongeon (tremplin et haut-vol) sur le site diveten.com et dans l'application iPhone DiveTen. ${open ? "Pendant la période d'aperçu, les résultats se consultent sans connexion ni compte." : "Pendant la période d'aperçu, toute personne peut s'y connecter avec son courriel et un code à usage unique."} Cette page dit quelles données DiveTen traite, où elles sont gardées et comment demander une correction ou un retrait.</p>
<h2>Période d'aperçu</h2>
<ul>
<li><strong>Statut.</strong> DiveTen est un aperçu non officiel, géré par son développeur. Il est gratuit, sans publicité ni pistage, et ses pages sont exclues des moteurs de recherche. Il n'est pas affilié à Plongeon Québec ni à Diving Plongeon Canada, et n'est pas approuvé par eux.</li>
<li><strong>Ce qui est montré sur les plongeurs.</strong> Leur nom, leur club, leur catégorie et leurs notes, tels qu'ils sont publiés en ligne après les compétitions, dans les livrets de résultats et la base de résultats de la fédération (voir «&nbsp;Les résultats&nbsp;» plus bas).</li>
<li><strong>Retrait d'un profil.</strong> Un plongeur, ou un parent ou un tuteur pour un mineur, écrit à ${CONTACT}, sans avoir à donner de raison. Le profil est masqué dans les 72&nbsp;heures, et le retrait est confirmé par écrit.</li>
<li><strong>Les visiteurs.</strong> ${open ? "Aucun courriel n'est demandé. Cloudflare reçoit l'adresse IP de chaque demande et garde des journaux techniques, peut-être hors du Québec; l'adresse sert à protéger le site et à limiter le nombre de demandes." : "Le courriel que vous entrez et un journal des connexions sont gardés par Cloudflare, peut-être hors du Québec, et servent seulement à la connexion."}</li>
<li><strong>Responsable de la protection des renseignements personnels.</strong> Le développeur de DiveTen, joignable à ${CONTACT}.</li>
<li><strong>Plainte.</strong> Vous pouvez porter plainte auprès de la <a href="https://www.cai.gouv.qc.ca">Commission d'accès à l'information du Québec</a>.</li>
<li><strong>Durée.</strong> L'aperçu dure jusqu'au 31&nbsp;janvier 2027, date à laquelle il sera réévalué.</li>
</ul>
<h2>Les données</h2>
<ul>
${
  open
    ? `<li><strong>Versions déjà installées de l'application.</strong> Une version installée avant l'accès libre peut encore demander une connexion&nbsp;: le courriel est alors entré sur la page de Cloudflare Access, DiveTen ne l'enregistre pas dans sa base de données, et le jeton de connexion reste dans le trousseau de l'appareil. Les courriels entrés auparavant restent dans les journaux de connexion de Cloudflare.</li>
`
    : `<li><strong>Votre courriel.</strong> Vous l'entrez sur la page de connexion de Cloudflare Access, qui vous envoie un code à usage unique pour vérifier que ce courriel est bien le vôtre. DiveTen lit ensuite ce courriel dans votre jeton de connexion pour savoir qui est connecté. Il ne l'enregistre pas dans sa base de données.</li>
<li><strong>Votre jeton de connexion.</strong> Sur le web, Cloudflare Access le garde dans un témoin (cookie) de votre navigateur. Sur iPhone, l'application le garde dans le trousseau de l'appareil et l'efface quand vous vous déconnectez. Depuis la version 1.0.4 de l'application, la fenêtre de connexion est privée&nbsp;: elle ne partage aucun témoin avec Safari. Se déconnecter ferme donc la session dans l'application, et chaque connexion redemande l'identification. Avant la version 1.0.4, une connexion laissait un témoin Cloudflare Access dans Safari, où il reste jusqu'à ce qu'Access le fasse expirer.</li>
`
}<li><strong>Les plongeurs que vous suivez et les copies hors ligne.</strong> Ils restent sur votre appareil, et DiveTen ne les garde pas sur ses serveurs. Sur le web, la liste suivie est dans un témoin de votre navigateur, et le navigateur garde les pages déjà ouvertes pour la consultation hors ligne, ainsi que la liste des noms et des clubs des plongeurs pour la recherche hors ligne. Sur iPhone, la liste suivie est dans les réglages de l'application, et les copies hors ligne dans son cache. Le site garde aussi votre langue et l'état du menu dans des témoins.</li>
<li><strong>Les résultats.</strong> Les noms des athlètes, leurs clubs, leurs catégories et leurs notes, tels qu'imprimés dans les livrets de résultats publiés en ligne après les compétitions, par exemple sur les sites de Plongeon Québec et de Diving Plongeon Canada, ou tels qu'ils figurent dans la base de résultats en ligne de Diving Plongeon Canada (integratedsports.net), qui donne les points de chaque plongeon sans les notes des juges. DiveTen lit ces livrets et cette base chaque nuit et ${open ? "montre les résultats à tout le monde, sans connexion" : "ne montre les résultats qu'aux personnes connectées"}.</li>
</ul>
<h2>Ce que DiveTen n'utilise pas</h2>
<p>DiveTen n'utilise ni statistiques d'audience, ni publicité, ni pistage. L'application iPhone n'intègre aucune bibliothèque tierce, et le site ne charge rien depuis d'autres sites.</p>
<h2>Où sont gardées les données</h2>
<p>DiveTen fonctionne chez Cloudflare&nbsp;: le site tourne sur Cloudflare Workers, les résultats sont dans une base Cloudflare D1, et les livrets originaux et les pages lues dans la base de résultats dans un stockage Cloudflare R2. ${open ? "Cloudflare Access gère la connexion des versions de l'application déjà installées." : "Cloudflare Access gère la connexion."} Cloudflare garde des journaux techniques des requêtes et des connexions.</p>
<h2>Combien de temps</h2>
<p>Les témoins de DiveTen expirent après un an. Sur iPhone, la déconnexion efface le jeton de l'application et les copies hors ligne, et ferme la session dans l'application&nbsp;; seul un témoin Cloudflare Access laissé dans Safari par une version antérieure à la 1.0.4 dure jusqu'à son expiration. La liste suivie reste jusqu'à ce que vous supprimiez l'application.</p>
<h2>Corriger ou retirer des données</h2>
<p>Le propriétaire de DiveTen peut corriger le nom d'un athlète ou d'un club, et masquer un athlète. Pour le demander, écrivez à ${CONTACT} en indiquant la compétition et le nom concerné.</p>
<p>Un athlète masqué disparaît aussitôt du site et de l'application. Les copies gardées sur un appareil pour la consultation hors ligne le montrent encore jusqu'à ce que cet appareil les mette à jour en ligne. Le livret original de l'organisateur ou la page de la base de résultats, lié depuis la page de la compétition, ne change pas&nbsp;: le nom y reste.</p>
<p>DiveTen ne crée aucun compte&nbsp;: pour ne plus l'utiliser, ${open ? "il suffit de fermer le site ou de supprimer l'application." : "il suffit de ne plus vous connecter."}</p>
<h2>Contact</h2>
<p>Écrivez à ${CONTACT}.</p>`;

const privacyEn = (open: boolean) => `<h2 class="lang-title">Privacy policy</h2>
<p class="meta">Updated December 29, 2026</p>
<p>DiveTen shows published springboard and platform diving results on the diveten.com website and in the DiveTen iPhone app. ${open ? "During the preview period, the results can be read with no sign-in and no account." : "During the preview period, anyone can sign in with their email and a one-time code."} This page says what data DiveTen handles, where it is kept, and how to ask for a correction or a removal.</p>
<h3>Preview period</h3>
<ul>
<li><strong>Status.</strong> DiveTen is an unofficial preview run by its developer. It is free, has no ads and no tracking, and its pages are kept out of search engines. It is not affiliated with or endorsed by Plongeon Québec or Diving Plongeon Canada.</li>
<li><strong>What is shown about divers.</strong> Their name, club, category and scores, as published online after competitions in results booklets and the federation's results database (see "Results" below).</li>
<li><strong>Removing a profile.</strong> A diver, or a parent or guardian for a minor, writes to ${CONTACT}; no reason is needed. The profile is hidden within 72 hours, and the removal is confirmed in writing.</li>
<li><strong>Visitors.</strong> ${open ? "No email is asked for. Cloudflare receives the IP address of each request and keeps technical logs, possibly outside Quebec; the address is used to protect the site and to limit the number of requests." : "The email you enter and a sign-in log are kept by Cloudflare, possibly outside Quebec, and used only to sign you in."}</li>
<li><strong>Person in charge of the protection of personal information.</strong> DiveTen's developer, reachable at ${CONTACT}.</li>
<li><strong>Complaints.</strong> You can file a complaint with the <a href="https://www.cai.gouv.qc.ca">Commission d'accès à l'information du Québec</a>.</li>
<li><strong>Duration.</strong> The preview runs until January 31, 2027, when it is reviewed.</li>
</ul>
<h3>The data</h3>
<ul>
${
  open
    ? `<li><strong>App versions already installed.</strong> A version installed before the site opened may still ask you to sign in: you then enter your email on the Cloudflare Access page, DiveTen does not store it in its database, and the sign-in token stays in the device's keychain. Emails entered earlier stay in Cloudflare's sign-in logs.</li>
`
    : `<li><strong>Your email.</strong> You enter it on the Cloudflare Access sign-in page, which sends you a one-time code to check that the email is yours. DiveTen then reads this email from your sign-in token to know who is signed in. It does not store it in its database.</li>
<li><strong>Your sign-in token.</strong> On the web, Cloudflare Access keeps it in a cookie in your browser. On iPhone, the app keeps it in the device's keychain and erases it when you sign out. From app version 1.0.4, the sign-in sheet is private: it shares no cookies with Safari. Signing out therefore ends the session in the app, and every sign-in asks you to identify yourself again. Before version 1.0.4, a sign-in left a Cloudflare Access cookie in Safari until Access expires it.</li>
`
}<li><strong>The divers you follow and offline copies.</strong> They stay on your device, and DiveTen does not keep them on its servers. On the web, the follow list is in a browser cookie, and the browser keeps pages you have opened for offline reading, along with the list of divers' names and clubs for offline search. On iPhone, the follow list is in the app's settings, and offline copies are in its cache. The site also keeps your language and the menu state in cookies.</li>
<li><strong>Results.</strong> Athletes' names, clubs, categories and scores, as printed in the results booklets published online after competitions, for example on the Plongeon Québec and Diving Plongeon Canada websites, or as listed in Diving Plongeon Canada's online results database (integratedsports.net), which gives each dive's points without the judges' scores. DiveTen reads these booklets and this database every night and ${open ? "shows the results to anyone, without a sign-in" : "shows the results only to signed-in people"}.</li>
</ul>
<h3>What DiveTen does not use</h3>
<p>DiveTen uses no audience analytics, no advertising and no tracking. The iPhone app includes no third-party library, and the website loads nothing from other sites.</p>
<h3>Where the data is kept</h3>
<p>DiveTen runs on Cloudflare: the site runs on Cloudflare Workers, results are in a Cloudflare D1 database, and the original booklets and the pages read from the results database are in Cloudflare R2 storage. ${open ? "Cloudflare Access handles sign-in for app versions already installed." : "Cloudflare Access handles sign-in."} Cloudflare keeps technical logs of requests and sign-ins.</p>
<h3>How long</h3>
<p>DiveTen's cookies expire after one year. On iPhone, signing out erases the app's token and the offline copies and ends the session in the app; only a Cloudflare Access cookie left in Safari by a version before 1.0.4 lasts until it expires. The follow list stays until you delete the app.</p>
<h3>Correct or remove data</h3>
<p>DiveTen's owner can correct an athlete's or a club's name, and can hide an athlete. To ask, write to ${CONTACT} and name the competition and the person.</p>
<p>A hidden athlete disappears at once from the site and the app. Copies saved on a device for offline reading still show the athlete until that device next updates them online. The organizer's original booklet or results database page, linked from the meet page, does not change: the name stays in it.</p>
<p>DiveTen creates no account: to stop using it, ${open ? "just close the site or delete the app." : "just stop signing in."}</p>
<h3>Contact</h3>
<p>Write to ${CONTACT}.</p>`;

const supportFr = (open: boolean) => `<h1>Aide</h1>
<p class="meta"><a href="#en">English</a></p>
<p>DiveTen présente les résultats publiés des compétitions de plongeon (tremplin et haut-vol), en français et en anglais, sur le web et sur iPhone.</p>
<h2>Application iPhone</h2>
<p>L'application DiveTen pour iPhone est offerte sur l'App Store.</p>
<p><a href="${APP_STORE_URL}">Télécharger DiveTen sur l'App Store</a></p>
${
  open
    ? `<h2>Accès</h2>
<p>Pendant la période d'aperçu, les résultats se consultent sans connexion ni compte, sur diveten.com et dans l'application iPhone.</p>
<p>Si une version déjà installée de l'application affiche «&nbsp;Connexion&nbsp;», mettez-la à jour, ou touchez «&nbsp;Se connecter&nbsp;» et entrez votre courriel, puis le code reçu.</p>
`
    : `<h2>Qui peut se connecter</h2>
<p>Pendant la période d'aperçu, toute personne peut se connecter avec son courriel et le code à usage unique reçu par courriel. La connexion passe par Cloudflare Access&nbsp;: vous entrez votre courriel, puis ce code, ou vous utilisez une clé d'identification déjà enregistrée. Il n'y a ni compte à créer ni mot de passe.</p>
<h2>Se connecter sur le web</h2>
<ol>
<li>Ouvrez <a href="/">diveten.com</a>.</li>
<li>Entrez votre courriel sur la page Cloudflare Access.</li>
<li>Entrez le code reçu par courriel.</li>
</ol>
<h2>Se connecter sur iPhone</h2>
<ol>
<li>Ouvrez l'application DiveTen&nbsp;: l'écran «&nbsp;Connexion&nbsp;» s'affiche.</li>
<li>Touchez «&nbsp;Se connecter&nbsp;». Une fenêtre de connexion privée Cloudflare Access s'ouvre&nbsp;: connectez-vous avec une clé d'identification ou avec le code reçu par courriel. Les versions de l'application avant 1.0.4 demandent d'abord d'autoriser iOS à utiliser diveten.com (diveten.i-den.click dans les versions de l'application avant 1.0.3).</li>
<li>Pour vous déconnecter, ouvrez Réglages et touchez «&nbsp;Se déconnecter&nbsp;».</li>
</ol>
<p>Si l'application affiche «&nbsp;Se connecter&nbsp;», touchez ce bouton pour rouvrir l'écran de connexion.</p>
<h2>Essayer avec des données d'exemple</h2>
<p>Sur l'écran «&nbsp;Connexion&nbsp;», touchez «&nbsp;Explorer avec des données d'exemple&nbsp;» pour parcourir l'application avec des données fictives, sans compte. L'étiquette «&nbsp;Données d'exemple&nbsp;» le rappelle sur chaque onglet. Pour revenir à la connexion, ouvrez Réglages et touchez «&nbsp;Quitter les données d'exemple&nbsp;».</p>
`
}<h2>Questions fréquentes</h2>
<dl>
<dt>Une compétition manque</dt>
<dd>DiveTen lit chaque nuit les livrets de résultats publiés en ligne. Une compétition apparaît une fois que son livret est publié et que le propriétaire de DiveTen l'a mise en ligne. Si elle manque encore quelques jours après la publication du livret, écrivez à ${CONTACT} avec son nom et ses dates.</dd>
<dt>Un résultat semble faux</dt>
<dd>DiveTen montre les résultats tels qu'imprimés dans le livret. Si l'erreur est dans le livret lui-même, signalez-la à l'organisateur de la compétition. Si DiveTen a mal lu le livret, écrivez à ${CONTACT} avec la compétition, l'épreuve et le nom de l'athlète.</dd>
<dt>Retirer un profil</dt>
<dd>Le propriétaire de DiveTen peut masquer un athlète&nbsp;: il disparaît aussitôt du site et de l'application. Les copies gardées sur un appareil pour la consultation hors ligne le montrent encore jusqu'à ce que cet appareil les mette à jour en ligne, et le livret original de l'organisateur, lié depuis la page de la compétition, ne change pas. Écrivez à ${CONTACT} pour le demander.</dd>
</dl>
<h2>Contact</h2>
<p>Écrivez à ${CONTACT}.</p>`;

const supportEn = (open: boolean) => `<h2 class="lang-title">Support</h2>
<p>DiveTen shows published springboard and platform diving results, in French and English, on the web and on iPhone.</p>
<h3>iPhone app</h3>
<p>The DiveTen iPhone app is on the App Store.</p>
<p><a href="${APP_STORE_URL}">Get DiveTen on the App Store</a></p>
${
  open
    ? `<h3>Access</h3>
<p>During the preview period, the results can be read with no sign-in and no account, on diveten.com and in the iPhone app.</p>
<p>If an app version already installed shows "Sign in", update it, or tap "Sign in" and enter your email, then the code you receive.</p>
`
    : `<h3>Who can sign in</h3>
<p>During the preview period, anyone can sign in with their email and the one-time code sent to it. Sign-in goes through Cloudflare Access: you enter your email, then that code, or you use a passkey you have already set up. There is no account to create and no password.</p>
<h3>Sign in on the web</h3>
<ol>
<li>Open <a href="/">diveten.com</a>.</li>
<li>Enter your email on the Cloudflare Access page.</li>
<li>Enter the code you receive by email.</li>
</ol>
<h3>Sign in on iPhone</h3>
<ol>
<li>Open the DiveTen app: the "Sign in" screen appears.</li>
<li>Tap "Sign in". A private Cloudflare Access sign-in sheet opens: sign in with a passkey or with the code you receive by email. App versions before 1.0.4 first ask you to allow iOS to use diveten.com (diveten.i-den.click in app versions before 1.0.3).</li>
<li>To sign out, open Settings and tap "Sign out".</li>
</ol>
<p>If the app shows "Sign in", tap it to open the sign-in screen again.</p>
<h3>Try it with sample data</h3>
<p>On the "Sign in" screen, tap "Explore with sample data" to use the app with fictional data and no account. A "Sample data" label on every tab reminds you. To go back to sign-in, open Settings and tap "Leave sample data".</p>
`
}<h3>Frequently asked questions</h3>
<dl>
<dt>A meet is missing</dt>
<dd>DiveTen reads the results booklets published online every night. A meet appears once its booklet is out and DiveTen's owner has made it visible. If it is still missing a few days after the booklet came out, write to ${CONTACT} with its name and dates.</dd>
<dt>A result looks wrong</dt>
<dd>DiveTen shows results as printed in the booklet. If the mistake is in the booklet itself, tell the meet's organizer. If DiveTen misread the booklet, write to ${CONTACT} with the meet, the event and the athlete's name.</dd>
<dt>Removing a profile</dt>
<dd>DiveTen's owner can hide an athlete: a hidden athlete disappears at once from the site and the app. Copies saved on a device for offline reading still show the athlete until that device next updates them online, and the organizer's original booklet, linked from the meet page, does not change. Write to ${CONTACT} to ask.</dd>
</dl>
<h3>Contact</h3>
<p>Write to ${CONTACT}.</p>`;

function page(title: string, fr: string, en: string, footer: string): string {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${APP_STORE_BANNER_META}
<title>${title}</title>
<link rel="icon" href="data:,">
<style>${STYLE}</style>
</head>
<body>
<header><a class="brand" href="/">${MARK}<span>DiveTen</span></a></header>
<main>
<section lang="fr">
${fr}
</section>
<section id="en" lang="en">
${en}
</section>
</main>
<footer>${footer}</footer>
</body>
</html>
`;
}

const pages = (open: boolean): Record<PublicPagePath, string> => ({
  "/privacy": page(
    "Politique de confidentialité · Privacy policy · DiveTen",
    privacyFr(open),
    privacyEn(open),
    `<a href="/support">Aide · Support</a>`,
  ),
  "/support": page(
    "Aide · Support · DiveTen",
    supportFr(open),
    supportEn(open),
    `<a href="/privacy">Politique de confidentialité · Privacy policy</a>`,
  ),
});
const PAGES = pages(false);
const OPEN_PAGES = pages(true);

export function handlePublicPage(request: Request, path: PublicPagePath, open: boolean): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }
  const body = (open ? OPEN_PAGES : PAGES)[path];
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: PUBLIC_PAGE_HEADERS,
  });
}
