# DiveTen: App Store listing draft

The text App Store Connect asks for, in French (the primary language, French (Canada)) and English.
Enter it when the app record exists (an owner step). The fields that wait for Den's answers are listed
at the end. Screenshots use the made-up fixture names of `api/v1/fixtures/`; no real person shows.

## Name and subtitle

Name, both languages: `DiveTen`.

Subtitle (30 characters at most), French:

```text
Résultats tremplin et haut-vol
```

English:

```text
Springboard & platform results
```

## Promotional text (170 characters at most)

French:

```text
Les résultats de plongeon du Québec et du Canada : compétitions, classements, chaque plongeon et vos plongeurs suivis, même hors ligne.
```

English:

```text
Quebec and Canadian diving results: meets, rankings, every dive and the divers you follow, even offline.
```

## Description

French:

```text
DiveTen montre les résultats des compétitions de plongeon, au tremplin et au haut-vol, lus dans les livrets publiés par Plongeon Québec et diving.ca.

• Compétitions : chaque compétition, ses épreuves par tremplin, le classement et le détail de chaque plongeon (code, coefficient, notes des juges, points).
• Calendrier : les compétitions de la saison de Plongeon Québec, à venir puis déjà tenues.
• Athlètes : cherchez un plongeur, suivez-le et retrouvez son dernier résultat en trois touches.
• Clubs : les athlètes et les compétitions de chaque club.
• Hors ligne : les pages déjà ouvertes restent lisibles sans réseau.
• Vos plongeurs suivis restent sur cet appareil.
• En français et en anglais.

Chaque compétition renvoie au livret original.

L'accès se fait sur invitation : entrez le courriel auquel vous avez été invité, et Cloudflare Access vous envoie un code de connexion.
```

English:

```text
DiveTen shows springboard and platform diving results, read from the booklets that Plongeon Québec and diving.ca publish.

• Meets: every meet, its events by board, the ranking and each dive in detail (code, degree of difficulty, judges' scores, points).
• Calendar: the meets of the Plongeon Québec season, upcoming then past.
• Athletes: search for a diver, follow them and reach their newest result in three taps.
• Clubs: each club's athletes and meets.
• Offline: pages you have opened stay readable with no network.
• The divers you follow stay on this device.
• In French and English.

Each meet links to its original booklet.

Access is by invitation: enter the email you were invited with, and Cloudflare Access sends you a login code.
```

## Keywords (100 characters at most)

French:

```text
plongeon,tremplin,haut-vol,résultats,compétition,classement,juges,notes,Québec,Canada,clubs
```

English:

```text
diving,springboard,platform,results,meet,rankings,scores,judges,Quebec,Canada,clubs,athletes
```

## Category

Primary: Sports. No secondary category.

## Age rating answers

Every content question is answered None or No:

- violence, sexual content or nudity, profanity or crude humour, horror or fear themes;
- alcohol, tobacco or drugs; medical or treatment information;
- gambling, simulated gambling, contests, loot boxes.

The capability questions:

- **Unrestricted web access:** No. The only web page the app opens itself is the Cloudflare Access
  sign-in page; calendar links, booklets, and the privacy policy and support links open in Safari.
- **User-generated content:** No.
- **Messaging or chat:** No.
- **Advertising:** No.
- **Parental controls, age assurance:** No.

Expected rating: 4+.

## App Privacy answers

These match `ios/DiveTen/PrivacyInfo.xcprivacy`:

- Data collected: **Contact Info → Email Address**.
  - Used for: **App Functionality**. Cloudflare Access signs in with it, Réglages shows it, and a
    request to hide a profile or to delete the sign-in keeps it so a person can answer.
  - Linked to the user: **Yes**.
  - Used for tracking: **No**.
- No other data type is collected. The followed divers and the kept replies stay on the device, and
  sign out deletes the kept replies.
- Tracking: **No**. No tracking domains, no advertising identifier, no third-party analytics.

## Export compliance

The app's Info.plist sets `ITSAppUsesNonExemptEncryption` to `NO`, so App Store Connect does not ask.
The app uses only exempt encryption: HTTPS through Apple's `URLSession` and Safari's login sheet,
and SHA-256 for the kept replies' file names.

## Notes for App Review

Paste this block into App Store Connect, App Review Information, Notes, and leave "Sign-in required"
unchecked: the sample-data mode replaces a test login.

```text
DiveTen shows springboard and platform diving results to an invite-only audience: the families and coaches of diving clubs. Members sign in with Cloudflare Access: they enter the email address they were invited with, and Access emails them a one-time login code.

Signed in, a diver's page has "Ask to hide this profile", and Settings has "Delete my sign-in"; a person does both by hand within 72 hours and answers by email. Neither button shows with sample data, which names no real person.

To review the app without an invitation, tap "Explore with sample data" under the sign-in page (in French: "Explorer avec des données d'exemple"). Every screen then works with fictional data bundled in the app: Meets (open a meet, an event, then a diver's dives), Calendar, Athletes (search "le", then follow a diver), Clubs and Settings. Each meet, athlete and club opens its own page. Every event opens the same sample event, except the two events that show only the final standings (Invitation d'automne de Val-des-Hérons 2025 and Championnat régional d'hiver), which open their own ranking; a result with dives opens the same diver's dives, and a result from the final standings opens its event. A "Sample data" label shows on every tab. To leave, open Settings and tap "Leave sample data"; the sign-in page shows again. Sample mode also ends when the app is relaunched.

Support: https://diveten.com/support
Privacy policy: https://diveten.com/privacy
Both pages are also linked in Settings.
```

## Screenshots

The source is the screenshot tour (`ios/DiveTenUITests/ScreenshotTour.swift`, `ios/README.md`), in
both languages, in this order:

1. `01-meets`: the meets list
2. `03-event`: an event's ranking
3. `04-dives`: a diver's dives with the judges' scores
4. `05-calendar`: the season calendar
5. `06-athletes`: a followed diver and the name search
6. `07-athlete`: a diver's page
7. `09-club`: a club's page
8. `11-offline`: a page read offline

Apple asks for a 6.9-inch iPhone and a 13-inch iPad. The tour runs on the iPhone 17 and the iPad Pro
11-inch simulators, so the submission cycle takes them again on the larger simulators.

## Waiting for Den

- **Privacy policy URL and support URL:** `https://diveten.com/privacy` and
  `https://diveten.com/support` (both answer without signing in; the `diveten.i-den.click` URLs
  keep answering). The App Store Connect fields (Privacy Policy URL, Support URL, App Review notes)
  change with the next version, 1.0.3.
- **Support email** shown in the listing (question 9).
- **Copyright line:** the name shown.
- **Listing type:** a public listing, an unlisted app, or TestFlight only (question 8).
- **Price and countries:** proposed free, in Canada.
