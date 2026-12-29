import { adapterCoversCountries, parseCountryCodes, type CountryInput } from "../core/countries.js";
import { CliError } from "../core/types.js";
import type { SourceInfo } from "../core/types.js";
import { todostuslibrosAdapter } from "./todostuslibros/index.js";
import { toSourceInfo, type AdapterCapability, type BookstoreAdapter } from "./types.js";

export type SourceInput = string | string[] | undefined;

export interface SourceSelection {
  adapters: BookstoreAdapter[];
  requestedSource: string;
  requestedSources: string[] | "all";
  countries: string[] | null;
}

export class AdapterRegistry {
  private readonly adapters: BookstoreAdapter[];

  constructor(adapters: BookstoreAdapter[]) {
    this.adapters = [...adapters];
  }

  list(): BookstoreAdapter[] {
    return [...this.adapters];
  }

  listInfo(country?: CountryInput): SourceInfo[] {
    const countries = parseCountryCodes(country);
    const adapters = countries
      ? this.adapters.filter((adapter) => adapterCoversCountries(adapter.countries, countries))
      : this.adapters;
    return adapters.map(toSourceInfo);
  }

  ids(): string[] {
    return this.adapters.map((adapter) => adapter.id);
  }

  countries(): string[] {
    const codes = new Set<string>();
    for (const adapter of this.adapters) {
      for (const code of adapter.countries) {
        const normalized = code.trim().toUpperCase();
        if (normalized) codes.add(normalized);
      }
    }
    return [...codes].sort();
  }

  get(id: string): BookstoreAdapter {
    const adapter = this.adapters.find((item) => item.id === id);
    if (!adapter) {
      throw unknownSourceError(id, this.ids());
    }
    return adapter;
  }

  select(options: { source?: SourceInput; country?: CountryInput } = {}): SourceSelection {
    const countries = parseCountryCodes(options.country);
    const requested = parseSourceSelector(options.source);
    const validIds = this.ids();

    let selected: BookstoreAdapter[];
    if (requested === "all") {
      selected = this.list();
    } else {
      selected = requested.map((id) => {
        const adapter = this.adapters.find((item) => item.id === id);
        if (!adapter) throw unknownSourceError(id, validIds);
        return adapter;
      });
    }

    if (countries) {
      selected = selected.filter((adapter) => adapterCoversCountries(adapter.countries, countries));
    }

    if (selected.length === 0) {
      throw noMatchingSourceError({
        requestedSources: requested,
        requestedCountries: countries,
        available: this.listInfo(),
      });
    }

    return {
      adapters: selected,
      requestedSource: requested === "all" ? "all" : requested.join(","),
      requestedSources: requested,
      countries,
    };
  }

  resolveSources(source?: SourceInput, country?: CountryInput): BookstoreAdapter[] {
    return this.select({ source, country }).adapters;
  }

  resolve(options: {
    source?: SourceInput;
    country?: CountryInput;
    capability: AdapterCapability;
    postalCode?: string;
  }): BookstoreAdapter[] {
    const selection = this.select({ source: options.source, country: options.country });
    const validIds = this.ids();
    const explicit = selection.requestedSources !== "all";

    let selected: BookstoreAdapter[];
    if (!explicit) {
      selected = selection.adapters.filter((adapter) => adapter.capabilities[options.capability]);
    } else {
      selected = [];
      for (const adapter of selection.adapters) {
        if (!adapter.capabilities[options.capability]) {
          throw new CliError(
            "INVALID_ARGUMENT",
            `Source "${adapter.id}" does not support ${options.capability}.`,
            { details: { source: adapter.id, capability: options.capability, validIds } }
          );
        }
        selected.push(adapter);
      }
    }

    if (options.postalCode) {
      selected = selected.filter((adapter) => adapterCoversPostalCode(adapter, options.postalCode!));
    }

    if (selected.length === 0) {
      throw new CliError(
        "INVALID_ARGUMENT",
        options.postalCode
          ? `No registered source covers postal code "${options.postalCode}" for ${options.capability}.`
          : `No registered source supports ${options.capability}.`,
        {
          details: {
            source: selection.requestedSource,
            capability: options.capability,
            postalCode: options.postalCode ?? null,
            countries: selection.countries,
            validIds,
          },
        }
      );
    }

    return selected;
  }
}

export function unknownSourceError(id: string, validIds: string[]): CliError {
  return new CliError(
    "UNKNOWN_SOURCE",
    `Unknown source "${id}". Valid source ids: ${validIds.join(", ") || "(none)"}.`,
    { details: { source: id, validIds } }
  );
}

export function noMatchingSourceError(options: {
  requestedSources: string[] | "all";
  requestedCountries: string[] | null;
  available: SourceInfo[];
}): CliError {
  const requestedSources = options.requestedSources === "all" ? ["all"] : options.requestedSources;
  const requestedCountries = options.requestedCountries ?? [];
  const availableSources = options.available.map((source) => ({
    id: source.id,
    countries: source.countries,
  }));
  const availableCountries = [
    ...new Set(options.available.flatMap((source) => source.countries.map((code) => code.toUpperCase()))),
  ].sort();

  const sourceLabel = requestedSources.join(", ");
  const countryLabel = requestedCountries.length ? requestedCountries.join(", ") : "(none)";
  const availableLabel =
    availableSources.map((source) => `${source.id} [${source.countries.join(", ") || "—"}]`).join("; ") || "(none)";

  return new CliError(
    "NO_MATCHING_SOURCE",
    `No matching source for sources ${sourceLabel} and countries ${countryLabel}. Available: ${availableLabel}.`,
    {
      details: {
        requestedSources,
        requestedCountries,
        availableSources,
        availableCountries,
      },
    }
  );
}

export function parseSourceSelector(source?: SourceInput): string[] | "all" {
  if (source === undefined) return "all";

  const tokens = (Array.isArray(source) ? source : [source])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);

  if (tokens.length === 0) return "all";
  if (tokens.length === 1 && tokens[0] === "all") return "all";
  if (tokens.includes("all")) {
    throw new CliError("INVALID_ARGUMENT", `Use --source all by itself, or list adapter ids without "all".`, {
      details: { source: tokens },
    });
  }
  return [...new Set(tokens)];
}

function adapterCoversPostalCode(adapter: BookstoreAdapter, postalCode: string): boolean {
  if (adapter.coversPostalCode) return adapter.coversPostalCode(postalCode);
  return adapter.countries.length > 0;
}

export const defaultRegistry = new AdapterRegistry([todostuslibrosAdapter]);
