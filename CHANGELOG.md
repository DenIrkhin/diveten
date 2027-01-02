# Changelog

## Unreleased
- An import no longer merges two diver records by itself: each pair it would have merged waits in
  admin > Duplicates, where the owner merges or rejects it. A switch, off by default, turns automatic
  merging back on. Records already merged stay as they are. The pairs an import leaves this way have
  their own section at the top of that page, with their number.
- The Duplicates page puts the merges, doubtful ones first, above the waiting pairs. It shows the
  200 most similar waiting pairs and counts them all, so it loads with tens of thousands waiting,
  and the deploy report lists each doubtful merge by date and reason.
- The Duplicates page shows each side's name, clubs and age groups, for every merge and every
  waiting pair, and puts the doubtful ones first with the reason.
- An event for which a booklet prints no result (blank score sheets only, or a results page printed
  before the event) is left out instead of stored with every total 0.00. It is listed as printed, not
  imported, and the stored booklets known to hold such events are read again once.
- A booklet or calendar the site refuses before saving anything no longer uses up the day's saving
  allowance, so the rest of the day's imports still load.
- High-diving booklets that print each event round by round are now read: each dive's marks and
  points, with the place after each round. A diver is stored only when every round's total is the one
  before plus its dives, and the dive points follow from the marks. Each such meet waits for the
  owner to check it before it is published.
- DiveMeets "Event Results" summaries are now read: each event's places, divers, countries and
  totals (no dives are printed). A synchro pair printed by initials is left out.
- Five 1997 to 1999 international meets load: synchro partners whose booklet prints one surname for
  both are kept as two divers. The site had refused each of those booklets whole.
- An import's log now says why the site refused a booklet or another write, not only its error
  number.
- Each import's log names every meet it published, also when the request had to be retried.
- A blank score sheet printed after a results page no longer replaces the results: the printed places
  and totals are stored, without dives, instead of 0.00. The stored booklets known to be affected
  are read again once.
- Results booklets made with Dive Live are now read dive by dive: each dive's code, height,
  difficulty, marks and points, with the totals and places. A row is stored only when its dive points
  follow from its marks and add up to the printed total, and the ranking page prints the same place
  and total. When an event is printed twice under one title, the copy that only repeats part of its
  dives is left out, and two identical copies are both left out and reported. Each such meet waits
  for the owner to check it before it is published.
- Quebec's hand-made regional finals and selections that print a column or a list for each board are
  read: one result a board, and the summed total is not stored. Where a table prints no place for a
  board, the places follow that board's scores. Two small Mauricie lists are read too: one with a
  group column (a diver printed twice on one board is stored once) and a club's dive table. These
  meets wait for the owner. A sheet that repeats the 2025 Capitale-Nationale finals is not read.
- DiveTen answers at `diveten.com` only: its former address under `i-den.click` is removed. App
  versions 1.0.0 to 1.0.2 no longer work; update from the App Store.
- A 2025 Ontario meet no longer waits on one athlete shown as two records (a family name spelled two
  ways in its booklet): the two become one record. Admin can undo the join.
- Four of the first Ontario meets that waited can publish: one gets the venue its title prints, one
  stops counting another meet's pages appended to its booklet (that meet's own booklet holds every
  result on them), and two athletes shown as two records each, one by a misspelled family name and
  one by swapped names, become one record each. Admin can undo both joins.
- A Thunder Bay club that stood under a second name again is one club, so a 2019 meet no longer
  waits on it.
- An import no longer fails once the site holds many results: it reads what is stored in small
  parts instead of all at once, and each part reads only its own meets. It pauses between the parts
  and waits longer before trying a refused step again.
- Each import's log now counts, without naming anyone, public meets the owner had hidden and
  province-split records stored with another sex than their results show.
- A meet the owner unpublished stays unpublished when a re-read finds it is the same meet as a public
  one and makes the two into one, and the server log says so. A meet only held for Ontario or marked
  as a second copy never hides a public one.
- An athlete's sex is read from their own results when results are matched or paired with them and in
  admin. Records split by province had kept the sex of the record they left.
- In hand-made result lists, a club code no longer stays in a diver's name when it touches a surname
  with an apostrophe or a second capital, or when a "Masters Women", "Novice Men" or similar heading
  stands beside the row. Rows under such a heading are filed under it, not under the list beside it.
- Canadian Masters result lists count as national meets, so they are Quebec's.
- An import that finds the site no longer saving results (3 booklets in a row) now ends there
  instead of going through every remaining file: the rest waits for the next run, and the run is
  reported as failed.
- Championship result books and dive-by-dive reports of other scoring software are now read
  (FINA and Omega detailed results, DiveMeets, WinDive and DiveRecorder), mostly World Series,
  world championship and international youth meets: each dive's code, difficulty, marks and points,
  with the totals and places. A row is stored only when its dive points add up to the totals the file
  prints and the page says the event. A row that does not, or whose surname cannot be told from the
  first name, is left out and listed as a problem of the meet. Each such meet waits for the owner to
  check it before it is published.
- A World Series, World Cup, world championship or FINA meet is filed like a national or
  international meet, never under the province whose city shares its host's name (`London`).
- The nightly loads more each day: a second run starts between 14:00 and 16:00 while something is
  left to load, the day's row budget is 1,000,000, a run reads up to 45 database meets and spends up
  to 30 minutes on Internet Archive copies, and it may take up to 120 minutes.
- Meet summaries with a column for each round (preliminaries, semi-finals, finals) are now read:
  each round's totals and places, with no dives, so the meet waits for the owner to check it before
  it is published. A row is stored only when its round scores add up to its printed totals. A table
  that prints no totals, a row that cannot be told apart, and a name or club printed over two lines
  are left out and listed as problems of the meet.
- The nightly also reads hand-made result lists and workbooks that no results page links, none of an
  Ontario meet: BC Diving's uploads and archived provincial, national and international lists and
  summaries by rounds. A file of BC Diving's that names no province counts as British Columbia's.
- The nightly also reads seasons from 1996-97 on: older results booklets outside Ontario and older
  meets of the federation's database. A meet that starts before September 2010 is never published by
  itself, in any province; the owner publishes it in admin.
- Results published as an Excel or Word file are now read the same way as a hand-made list, when a
  results page links them as results.
- Results published as a hand-made list (places, names, clubs and totals, no dives) are now read
  as well as meet booklets. A list is read only when it is plainly one. A list gives no venue and no
  dives, so its meet waits for the owner to check it before it is published. A diver's birth date
  in a list is never read. A total of 1 m and 3 m together, or a row whose names and club cannot be
  told apart, is left out and listed as a problem of the meet. A list left with no row at all
  stores no meet; its problem lines go to the nightly's log.
- The nightly stops starting listed booklets and database meets early enough for new meets to be
  published by the same run.
- When a page or the app's data fails to load, the server log now says what kind of error it was and
  on which kind of page. That line never holds search words, ids or other details of the request.
- The Ontario meets stored unpublished wait for a publish in admin; the nightly leaves them.
- The nightly also reads the Ontario results booklets that no results page links: federation and
  Diving Canada uploads.
- The nightly also reads the results booklets outside Ontario that no results page links, from
  2010-11 on: federation, club and Diving Canada uploads, archived copies of removed booklets, and
  Plongeon Québec's 2011-2012 season. They cover Quebec, British Columbia, Alberta, Saskatchewan,
  Manitoba, Newfoundland and Labrador, and national meets.
- A meet the owner unpublishes in admin stays unpublished: no import and no nightly publishes it
  again, or a second copy of it under another file, until the owner publishes it. Meets unpublished
  earlier stay so too if they were public when provinces came; one unpublished before that, or first
  published since, has no record until the owner unpublishes it again with the bulk button.
- Stored results of other provinces' meets, already public ones included, move off the record of an
  athlete known elsewhere, onto one of their own listed in admin > Duplicates; merging the pair joins
  them again.
- The nightly also reads meets that have no results booklet from the federation's results database
  (Diving Plongeon Canada on Integrated Sports): meets from 2010-11 on, up to thirty a night. Its pages give
  each dive's code, difficulty and points but no judge scores or ranks, so places follow the totals
  and these meets are published only by the owner, in /admin. The privacy page names the database.
- A meet held abroad whose venue is a country name, or ends in a country code or name
  (`London, GBR`, `England`, with or without accents) is no longer taken for a Canadian city of the
  same name.
- A province other than Quebec that is open to everyone now publishes its earlier seasons by itself:
  the nightly publishes each complete meet from September 2010 on that passes the admin's checks.
- Results of a meet in a province other than Quebec no longer join an athlete known only from
  elsewhere: they start their own record, listed in admin > Duplicates for the owner to join.
- DiveTen can be opened without sign-in, on the web and in the iOS app, behind a switch that is off:
  nothing is open today. Open, it stays out of search engines and limits how fast one address can
  read; the admin pages keep their sign-in.
- 44 mistakes in stored results, found by checking them against the booklets, are fixed: clubs
  printed two ways or after a tier mark, dive lines that were missing, meet dates, and three
  meets listed twice. These corrections split or join no athlete record.
- More stored results are corrected from the booklets: clubs listed under two names are one club,
  results printed without a club get the diver's club from the same meet, two meets get their
  venue, and five region teams no longer show as divers. These corrections split or join no athlete
  record.
- Up to 25 athletes who showed as two records, because a booklet printed the given name first or
  spelled the family name two ways, are each one record now. A pair whose results are of more than
  one province stays two records. Every join is listed in admin with its undo.
- A change to the live database is now backed up first, and the backup is restored and checked
  before the change is applied.
- A new or changed booklet is read more completely: a club printed after its tier mark ("T1")
  is the club itself, a group code with a tier is no longer taken for a club, and dive lines with
  no position letter, a dot for the difficulty or a score run into it are read. Booklets already
  stored are not read again.
- Ontario, British Columbia, Alberta, Saskatchewan, Manitoba and Newfoundland and Labrador: each
  meet, club and diver now has a province, and same-named divers or clubs of two provinces stay
  apart. Only the owner's account sees a new province until it is opened, one by one; everyone else
  sees Quebec and the meets already published.
- That account picks the province in Settings, on the web and in the iOS app: Quebec first, and the
  last choice is kept.
- Two children with the same name stay two divers: a new result joins a diver only through a club
  they have dived for and an age that fits. A diver who changes club appears twice until the owner
  merges the two records in admin > Duplicates. Stored records are not split by club.
- The support page no longer says the iPhone app is on the App Store in Canada only.
- The iOS app is version 1.1.1: version 1.1.0 is approved, so App Store Connect takes no more builds
  of it.
- In the iOS app, the share sheet of a result's picture offers "Save Image", which keeps it in
  Photos.
- In the iOS app, the note on hiding a profile points to diveten.com/support instead of "the person
  who invited you", which was wrong for someone nobody invited.
- In the iOS app, VoiceOver names totals and entry counts, says a failed sign-in, search and
  Compare results, load errors and a tapped day's meets, reads the follow star as on or off and a page's title as a
  heading, and in the month calendar stops only on days with a meet and on today. That calendar
  marks each section with its own shape, the level filter wraps instead of scrolling sideways, and
  at the largest text sizes a meet's tags sit under its name.
- One athlete, one record: a new booklet that prints a name as first name then family name, or with
  "19+" after it, now joins the athlete it belongs to (same club, ages that fit). A broken French
  accent and any other doubt wait in admin > Duplicates. Records already stored stay as they are
  until the owner has read the list.
- A diver's page has a "Progress" chart, on the web and in the iOS app: the totals over time, one
  line for each set of totals that compare (two results or more).
- A tap on a personal best total shows its place in the diver's club and in the age group, among
  results in DiveTen with the same board, event kind, sex, age group, number of dives and dive
  heights. The result's dives are one tap further.
- A season ranking, on the web and in the iOS app, reached from the meets list: every meet from
  1 September to 31 August together, by age group and board, with one row per athlete or synchro
  pair showing their best total, the meet and its date. A row opens that result. Women's, men's and
  mixed events, different numbers of dives and different dive heights are separate lists.
- A club's page also shows "Best in DiveTen": the club's best total in each of those lists, by age
  group. These are the results published in DiveTen, not official records.
- In the iOS app, a star on a club's page follows the whole club. Followed clubs are listed with the
  followed divers and stay on the device.
- In the iOS app, a meet with a date can be added to the phone's calendar, from the calendar or
  from its own page. The app asks for no permission and does not read the calendar.
- In the iOS app, a result can be shared as a picture with the name, points, rank and meet: from
  an entry's share button, or with a long press on a row of a ranking.
- A club's page, on the web and in the app, now shows its medal count, its best athletes by event,
  its age groups and its seasons, then its ten newest meets with their city, with the older ones one
  tap away. Medals are places 1 to 3 of the deciding round, without visitors or exhibition entries.
- Each diver's page has a "Compare" row, on the web and in the iOS app. Pick a second diver by name
  to see both side by side: personal bests and season bests (September to August) on the same event,
  age group, heights and number of dives, medals by board, and the meets they both dived in.
- Each diver's page has a "Personal Bests" row, on the web and in the iOS app. It opens the best
  total of each event and age group, and the best score of each dive, for all time or one year and
  by board. Totals compare only on the same board, event kind, age group, number of dives and dive
  heights, and the number of dives is shown. A total of 0.00, or one made of fewer dives than others
  in its event, is left out. A result's page says when it holds the diver's personal best. These
  replace "Best totals" in the view by board, which compared totals made of different numbers of
  dives.
- Tapping a dive code on a diver's dives, on the website and in the iOS app, shows what the code
  means (group, take-off direction, somersaults, twists, position), the DDs booklets print for it
  from each board, and how often the diver did it with their best and average points.
- The iOS app has a home-screen widget with a diver's latest result: name, event, meet, date, rank
  and points. A tap opens the result in the app. Edit Widget picks the diver; until then it shows the
  diver followed last. It is in French and English and asks to open DiveTen when signed out.
- Complete meets of fall 2026 publish by themselves: after each nightly ingest, every meet that
  starts on or after 2026-08-15, is parsed, has events and passes the admin's checks is published.
  The nightly report says "<n> published, <m> held (reasons); <k> left alone (reasons)", so it
  says why a meet before 2026-08-15 or with no start date is left alone. Earlier meets and held
  meets still wait for the owner in `/admin`.
- The nightly report counts the fall 2026 meets already published, so a meet the owner published in
  `/admin` shows in the report.
- `bun run dev:local` also serves the local app on port 8785 as a signed-in reader who is not the
  owner: app pages work and `/admin` answers 403.
- The nightly ingest no longer fails when a booklet link answers with a web page instead of the
  PDF. Such a booklet counts as "not a PDF", is neither read nor stored, and the report shows
  "<n> not a PDF". The run still fails when more than 10% of a pass's booklets are not a PDF.
- In the iOS app, the ranking, a diver's dives, a diver's page and the followed divers keep whole
  names and event labels at the largest text sizes, with the rank and total on the next line, and
  the month calendar fits the screen with clear space between its days. VoiceOver reads ranks as
  "Rang 1" and names each calendar link's meet. A ranking and a diver's page explain HC and V, and
  a meet's filter offers only the sexes its events have.
- Results pages: a total that opens a dive sheet now ends in `›` and tells screen readers whose
  dives it opens; phones show the FR/EN switch in the header; a followed athlete's page shows
  ★ Suivi; rankings explain the HC, EX and V tags under the table; a meet offers only the sex
  filters its events have; struck scores, event counts and the meets and clubs lists read
  correctly with a screen reader.
- Website pages are easier to see and use: a dark-blue keyboard focus ring on light pages,
  underlined links in text, a darker gold first-place medal in dark mode, stronger penalty and
  search-box colours, a one-row sort form on phones, the FR/EN switch styled in the phone header,
  and tab names that wrap instead of being cut at large text sizes.
- iOS app: pull down to refresh a list, and lists reload when you come back to the app. Athlètes
  with no followed diver offers a Rechercher button, Sign out asks before it removes the offline
  results, and Rechercher no longer says "Aucun résultat" while its lists load or fail.
- iOS app: Réglages ends with Rate DiveTen (Évaluer DiveTen), which opens the App Store's page to
  write a review. The app asks for a rating with Apple's prompt after a follow from the second day
  of use, or on the third day, at most once per version and never right after signing in.
