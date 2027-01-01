import { describe, expect, test } from "bun:test";
import type { BookletEvent } from "../src/domain/types.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";

// Layouts of Quebec's published regional tables; every name and total is made up.

const rows = (event: BookletEvent) =>
  event.entries.map((e) => [e.rank, e.divers.join(" / "), e.total]);
const heads = (events: BookletEvent[]) =>
  events.map((e) => [e.sex, e.apparatus, e.ageGroup, e.title]);

const PAIRED = `
                         Résultats Finale régionale des Jeux du Québec 2024
                                        CAPITALE-EXEMPLE
                    Filles 12-14 ans                                          Garçons 12-14 ans
                        Résultats                                                 Résultats
Nom          Prénom     1m       3m      Cumulatif Classement Catégorie   Nom        Prénom    1m       3m      Cumulatif Classement Catégorie
Example      Anna       150,5    160,5        311        1 Espoir         Invented   Carl      100,5    120        220,5        1 Espoir
Sample       Bea        170,25   100,75       271        2 Provincial                                                  0
Madeup       Cleo          122                   122       3 Espoir
Nobody       Dana       108,95          0        108,95    4      Espoir

Athlète sélectionné.e
`;

describe("regional tables", () => {
  test("stores one entry a board of side-by-side tables, ranked by that board's score", () => {
    const booklet = parseBooklet(PAIRED);

    expect(booklet.problems).toEqual([]);
    expect(booklet.meet).toEqual({
      name: "Résultats Finale régionale des Jeux du Québec 2024",
      venue: "",
      startDate: null,
      endDate: null,
    });
    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "12-14 ans", "Filles 12-14 ans 1m, CAPITALE-EXEMPLE"],
      ["F", "3m", "12-14 ans", "Filles 12-14 ans 3m, CAPITALE-EXEMPLE"],
      ["M", "1m", "12-14 ans", "Garçons 12-14 ans 1m, CAPITALE-EXEMPLE"],
      ["M", "3m", "12-14 ans", "Garçons 12-14 ans 3m, CAPITALE-EXEMPLE"],
    ]);
    // The lone score stands in the 1m column; a score of 0 is a board not dived.
    expect(rows(booklet.events[0])).toEqual([
      [1, "Sample, Bea", 170.25],
      [2, "Example, Anna", 150.5],
      [3, "Madeup, Cleo", 122],
      [4, "Nobody, Dana", 108.95],
    ]);
    expect(rows(booklet.events[1])).toEqual([
      [1, "Example, Anna", 160.5],
      [2, "Sample, Bea", 100.75],
    ]);
  });

  test("reads no file with a sum that is not that of its row's scores", () => {
    const booklet = parseBooklet(
      PAIRED.replace("170,25   100,75       271", "170,25   100,75       281"),
    );

    expect(booklet.events).toEqual([]);
  });

  test("reads no file with a row it would pass over", () => {
    // Names one space from their scores make one cell, with no score of its own.
    const run = PAIRED.replace(/Example {6}Anna.*$/m, "Example Anna 150,5 160,5 311 1 Espoir");

    expect(parseBooklet(run).events).toEqual([]);
  });

  test("gives a page that names no region its own age groups", () => {
    const next = PAIRED.replace("CAPITALE-EXEMPLE", "")
      .replace("Filles 12-14 ans", "Filles 15-17 ans")
      .replace("Garçons 12-14 ans", "Garçons 15-17 ans");
    const booklet = parseBooklet(`${PAIRED}\f${next}`);

    expect(booklet.events.slice(4).map((e) => e.title)).toEqual([
      "Filles 15-17 ans 1m",
      "Filles 15-17 ans 3m",
      "Garçons 15-17 ans 1m",
      "Garçons 15-17 ans 3m",
    ]);
  });

  test("reads three lists side by side by their own places, not their sum list", () => {
    const booklet = parseBooklet(`
                                  Finale Régionale des Jeux du Québec
                                           Capitale Exemple
                                           Filles 12-14 Espoir
     Athlète          Total 1m      Rang          Athlète          Total 3m   Rang          Athlète          Total Rang
   Anna Example         176,6        1           Bea Sample         166,2      1           Anna Example       342,8  1
    Bea Sample          143          2          Anna Example          0        0            Bea Sample        999    2

        Délégation Capitale Exemple
       Anna Example       Esp 12-14      F
`);

    expect(booklet.problems).toEqual([]);
    expect(heads(booklet.events)).toEqual([
      ["F", "1m", "12-14 Espoir", "Filles 12-14 Espoir 1m, Capitale Exemple"],
      ["F", "3m", "12-14 Espoir", "Filles 12-14 Espoir 3m, Capitale Exemple"],
    ]);
    expect(rows(booklet.events[0])).toEqual([
      [1, "Anna Example", 176.6],
      [2, "Bea Sample", 143],
    ]);
    expect(rows(booklet.events[1])).toEqual([[1, "Bea Sample", 166.2]]);
  });

  test("reads a registration sheet's scores and places, and no birth date or telephone", () => {
    const booklet = parseBooklet(`
                                 FINALE DES JEUX DU QUÉBEC
                    Région
              Exemple HIVER 2026
                                        INSCRIPTION
                                       Date de         Pointage                      Pointage
            NOM         PRÉNOM  Sexe   naissance                                                   Catégories
                                                    1m          Rg                3m        Rg
                                     J   M   A
      1    Example       Anna     F  15  10  11     137,35       2                116,25     1     Espoir 15-17 ans
      2    Sample        Bea      F  30   6  12     147,75       1                                 Espoir 15-17 ans
      7
                                                                                                   # certification entraîneur
Ent       Madeup        Cleo      F   21   7   3    555-555-0100  H0H 0H0        555-555-0101  H0H 0H0   0000000
Juge 1    Dana          Nobody
`);

    expect(booklet.problems).toEqual([]);
    expect(booklet.meet.name).toBe("FINALE DES JEUX DU QUÉBEC Exemple HIVER 2026");
    expect(rows(booklet.events[0])).toEqual([
      [1, "Sample, Bea", 147.75],
      [2, "Example, Anna", 137.35],
    ]);
    expect(rows(booklet.events[1])).toEqual([[1, "Example, Anna", 116.25]]);
    expect(JSON.stringify(booklet)).not.toMatch(/555|H0H|Madeup|15 ?10 ?11/);
  });

  test("reads a document's column of points a board, with its printed date and place", () => {
    const booklet = parseBooklet(
      [
        "Résultats sélection régional exemple",
        "Date de la compétition : 15 décembre 2024",
        "Lieu : Piscine Exemple",
        "",
        "Résultats athlètes Espoirs 15-17 ans F",
        "\vAthlète   Résultats tremplin 1m   Résultats tremplin 3m",
        "\vAnna Example   135,1 points   117,4 points",
        "\vBea Sample   149,3 points   -",
      ].join("\n"),
    );

    expect(booklet.meet).toEqual({
      name: "Résultats sélection régional exemple",
      venue: "Piscine Exemple",
      startDate: "2024-12-15",
      endDate: "2024-12-15",
    });
    expect(rows(booklet.events[0])).toEqual([
      [1, "Bea Sample", 149.3],
      [2, "Anna Example", 135.1],
    ]);
    expect(rows(booklet.events[1])).toEqual([[1, "Anna Example", 117.4]]);
  });

  test("reads a club's dive table by the total that its dives' points add up to", () => {
    const table = `
Finale régionale des Jeux du Québec
              Exemple
           18 décembre 2022

                                  Femmes groupe A 1m
          Nom          Groupe               Club               No. de Plongeon          Cotes           total
Anna Example           A        Club de Plongeon de Trois-   101 C 1.2           6.0 5.5 5.5    20.4    37.90
                                Exemples                     401 C 1.4           4.0 4.0 4.5    17.5
`;
    const booklet = parseBooklet(table);

    expect(booklet.problems).toEqual([]);
    expect(booklet.meet.startDate).toBe("2022-12-18");
    expect(heads(booklet.events)).toEqual([["F", "1m", "groupe A", "Femmes groupe A 1m"]]);
    expect(booklet.events[0].entries.map((e) => [e.rank, e.divers[0], e.club, e.total])).toEqual([
      [1, "Anna Example", "Club de Plongeon de Trois-Exemples", 37.9],
    ]);
    expect(parseBooklet(table.replace("37.90", "38.90")).events).toEqual([]);
  });

  test("reads a group column and stores no second result of a diver on one board", () => {
    const booklet = parseBooklet(`
Finale régionale des Jeux du Québec
              Exemple
           16 décembre 2023
                               Garçon 12-14 ans Espoir 1m
Rang                     Nom            Groupe                        Club            total
 1     Carl Invented              12-14 ans Espoir G   Club Plongeon Exemple   109,5
                               Filles 12-14 ans Espoir 3m
Rang                     Nom           Groupe                        Club             total
 1     Anna Example               12-14 ans Espoir F Club Plongeon Exemple     127,75
                            Garçon 12-14 ans Espoir 1m
Rang                  Nom            Groupe                        Club            total
 1     Carl Invented           12-14 ans Espoir G   Club Plongeon Exemple   110,25
`);

    expect(booklet.problems.map((p) => p.reason)).toEqual(["diver listed twice on one board"]);
    expect(
      booklet.events.map((e) => [e.sex, e.apparatus, e.entries.map((x) => [x.club, x.total])]),
    ).toEqual([
      ["M", "1m", [["Club Plongeon Exemple", 109.5]]],
      ["F", "3m", [["Club Plongeon Exemple", 127.75]]],
    ]);
  });
});
