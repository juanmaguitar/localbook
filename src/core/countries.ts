import { CliError } from "./types.js";

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

/** Officially assigned ISO 3166-1 alpha-2 codes. */
const ISO_ALPHA2_CODES = new Set(
  `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS
  BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE
  EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
  HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC
  LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA
  NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
  SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO
  TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
  `
    .trim()
    .split(/\s+/)
);

export type CountryInput = string | string[] | undefined;

export function countryDisplayName(code: string): string {
  return REGION_NAMES.of(code) ?? code;
}

export function isIsoAlpha2Country(code: string): boolean {
  return ISO_ALPHA2_CODES.has(code);
}

export function invalidCountryError(raw: string, reason: string): CliError {
  return new CliError("INVALID_COUNTRY", reason, {
    details: { country: raw },
  });
}

/** Parse CLI/MCP country input into unique uppercase ISO 3166-1 alpha-2 codes. */
export function parseCountryCodes(input: CountryInput): string[] | null {
  if (input === undefined) return null;

  const parts = (Array.isArray(input) ? input : [input]).flatMap((value) => value.split(","));
  const tokens = parts.map((part) => part.trim()).filter(Boolean);

  if (tokens.length === 0) {
    throw invalidCountryError(Array.isArray(input) ? input.join(",") : input, "Provide at least one ISO 3166-1 alpha-2 country code.");
  }

  const codes: string[] = [];
  for (const token of tokens) {
    const code = token.toUpperCase();
    if (!isIsoAlpha2Country(code)) {
      throw invalidCountryError(
        token,
        `Invalid country code "${token}". Use ISO 3166-1 alpha-2 codes such as ES or PT.`
      );
    }
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

export function adapterCoversCountries(adapterCountries: string[], requested: string[]): boolean {
  const covered = new Set(adapterCountries.map((code) => code.trim().toUpperCase()).filter(Boolean));
  return requested.some((code) => covered.has(code));
}
