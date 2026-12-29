import { CliError } from "./types.js";

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

export type CountryInput = string | string[] | undefined;

export function countryDisplayName(code: string): string {
  return REGION_NAMES.of(code) ?? code;
}

export function isIsoAlpha2Country(code: string): boolean {
  if (!/^[A-Z]{2}$/.test(code)) return false;
  const name = REGION_NAMES.of(code);
  return Boolean(name) && name !== code && name !== "Unknown Region";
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
