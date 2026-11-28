import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { detectSlashOrder, formatCents, nameKey, parseDate, parseEmail, parseMoney, parsePhone, tidyName } from "./parse";

const ok = <T>(p: { ok: boolean; value?: T }) => {
  assert.equal(p.ok, true, JSON.stringify(p));
  return p.value as T;
};
const err = (p: { ok: boolean; error?: string }) => {
  assert.equal(p.ok, false, JSON.stringify(p));
  return p.error!;
};

describe("parseMoney (rule 1: never guess a number)", () => {
  it("reads plain amounts into cents", () => {
    assert.equal(ok(parseMoney("1150.00")), 115000);
    assert.equal(ok(parseMoney("2100.5")), 210050);
    assert.equal(ok(parseMoney("0.00")), 0);
    assert.equal(ok(parseMoney("-120.00")), -12000);
    assert.equal(ok(parseMoney("1340")), 134000);
  });
  it("tidies € and an unambiguous thousands separator, and says so", () => {
    const p = parseMoney("€1,495.00");
    assert.equal(ok(p), 149500);
    assert.match((p as { tidied?: string }).tidied!, /removed €/);
  });
  it("refuses 1.340,00 as ambiguous", () => {
    assert.match(err(parseMoney("1.340,00")), /ambiguous/);
  });
  it("refuses 1,340 (thousands or decimal?)", () => {
    assert.match(err(parseMoney("1,340")), /ambiguous/);
  });
  it("refuses words and blanks", () => {
    assert.match(err(parseMoney("one thousand")), /not a number/);
    assert.match(err(parseMoney("")), /blank/);
    assert.match(err(parseMoney("   ")), /blank/);
  });
  it("refuses bracketed negatives rather than guess the sign", () => {
    assert.match(err(parseMoney("(120.00)")), /brackets/);
  });
  it("formats cents as euro", () => {
    assert.equal(formatCents(149500), "€1,495.00");
    assert.equal(formatCents(-12550), "-€125.50");
  });
});

describe("parseDate (rule 1: never guess a date)", () => {
  it("reads dd/mm/yyyy when staff confirm the file is day-first", () => {
    assert.equal(ok(parseDate("01/10/2026", "DMY")), "2026-10-01");
    assert.equal(ok(parseDate("31/10/2026", "DMY")), "2026-10-31");
  });
  it("refuses 10/01/2026 when the format hasn't been chosen", () => {
    assert.match(err(parseDate("10/01/2026", null)), /day\/month or month\/day/);
  });
  it("accepts a slash date that can only be one thing even with no format chosen", () => {
    assert.equal(ok(parseDate("31/10/2026", null)), "2026-10-31");
    assert.equal(ok(parseDate("05/05/2026", null)), "2026-05-05");
  });
  it("never flips a date that contradicts the chosen format", () => {
    assert.match(err(parseDate("31/10/2026", "MDY")), /doesn't fit/);
  });
  it("rejects dates that don't exist", () => {
    assert.match(err(parseDate("31/09/2026", "DMY")), /doesn't exist/);
    assert.match(err(parseDate("29/02/2026", "DMY")), /doesn't exist/);
  });
  it("reads unambiguous written and ISO dates, noting the tidy-up", () => {
    assert.equal(ok(parseDate("1 Oct 2026", "DMY")), "2026-10-01");
    assert.equal(ok(parseDate("1 October 2026", null)), "2026-10-01");
    assert.equal(ok(parseDate("2026-10-01", "DMY")), "2026-10-01");
  });
  it("suggests a format only from real evidence", () => {
    assert.equal(detectSlashOrder(["01/10/2026", "31/10/2026"]).suggestion, "DMY");
    assert.equal(detectSlashOrder(["01/10/2026", "10/01/2026"]).suggestion, null);
    assert.equal(detectSlashOrder(["31/10/2026", "10/31/2026"]).suggestion, null);
  });
});

describe("contact details", () => {
  it("trims and lower-cases emails, and rejects broken ones", () => {
    assert.equal(ok(parseEmail(" sorcha.macgiolla19@example.com ")), "sorcha.macgiolla19@example.com");
    assert.equal(ok(parseEmail("Aoife.byrne1@example.com")), "aoife.byrne1@example.com");
    assert.match(err(parseEmail("padraig.murphy6@@example.com")), /usable/);
    assert.equal(ok(parseEmail("")), null);
  });
  it("normalises Irish phone numbers and keeps international ones", () => {
    assert.equal(ok(parsePhone("087 451 2219")), "+353874512219");
    assert.equal(ok(parsePhone("+353 86 106 4412")), "+353861064412");
    assert.equal(ok(parsePhone("+44 7700 900123")), "+447700900123");
    assert.match(err(parsePhone("0871234")), /incomplete/);
  });
  it("tidies names typed in capitals or with stray spaces", () => {
    assert.equal(ok(tidyName("  FERGAL QUINN  ")), "Fergal Quinn");
    assert.equal(ok(tidyName("CIARÁN O'BRIEN")), "Ciarán O'Brien");
    assert.equal(ok(tidyName("Róisín Ní Bhriain")), "Róisín Ní Bhriain");
  });
  it("compares names without case or accents", () => {
    assert.equal(nameKey("Úna Daly"), nameKey("una daly"));
    assert.equal(nameKey("Seán Ó Súilleabháin"), "sean o suilleabhain");
  });
});
