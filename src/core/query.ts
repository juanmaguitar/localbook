import { AdapterRegistry, defaultRegistry, parseSourceSelector, type SourceInput } from "../adapters/registry.js";
import type { AdapterCapability, BookstoreAdapter } from "../adapters/types.js";
import { countryDisplayName, parseCountryCodes, type CountryInput } from "./countries.js";
import { CLI_VERSION, PoliteHttpClient } from "./http.js";
import { normalizeIsbn } from "./isbn.js";
import {
  BookDetail,
  BookstoreSearchResult,
  CliError,
  CountriesResult,
  DoctorReport,
  IsbnLookupResult,
  SearchResult,
  SourceError,
  SourcesResult,
  StockResult,
} from "./types.js";

export interface QuerySelectionOptions {
  source?: SourceInput;
  country?: CountryInput;
}

function toSourceError(source: string, err: unknown): SourceError {
  if (err instanceof CliError) {
    return { source, error: err.toJSON().error };
  }
  return {
    source,
    error: {
      code: "NETWORK_ERROR",
      message: err instanceof Error ? err.message : String(err),
    },
  };
}

function allFailed(errors: SourceError[], successCount: number): boolean {
  return successCount === 0 && errors.length > 0;
}

async function fanOut<T>(
  adapters: BookstoreAdapter[],
  run: (adapter: BookstoreAdapter) => Promise<T>
): Promise<{ successes: Array<{ adapter: BookstoreAdapter; value: T }>; errors: SourceError[] }> {
  const settled = await Promise.allSettled(adapters.map(async (adapter) => ({ adapter, value: await run(adapter) })));
  const successes: Array<{ adapter: BookstoreAdapter; value: T }> = [];
  const errors: SourceError[] = [];

  for (const [index, result] of settled.entries()) {
    const adapter = adapters[index]!;
    if (result.status === "fulfilled") {
      successes.push(result.value);
    } else {
      errors.push(toSourceError(adapter.id, result.reason));
    }
  }

  return { successes, errors };
}

function requireMethod<T>(adapter: BookstoreAdapter, capability: AdapterCapability, method: T | undefined): T {
  if (!method) {
    throw new CliError("INVALID_ARGUMENT", `Source "${adapter.id}" does not implement ${capability}.`, {
      details: { source: adapter.id, capability },
    });
  }
  return method;
}

function requestedSourceLabel(source?: SourceInput): string {
  const parsed = parseSourceSelector(source);
  return parsed === "all" ? "all" : parsed.join(",");
}

function fanOutMeta(adapters: BookstoreAdapter[], country?: CountryInput) {
  return {
    sources: adapters.map((adapter) => adapter.id),
    countries: parseCountryCodes(country),
  };
}

export async function searchBooks(
  query: string,
  options: QuerySelectionOptions & { limit?: number; noCache?: boolean } = {},
  registry: AdapterRegistry = defaultRegistry
): Promise<SearchResult> {
  const adapters = registry.resolve({
    source: options.source,
    country: options.country,
    capability: "search",
  });
  const { successes, errors } = await fanOut(adapters, (adapter) =>
    requireMethod(adapter, "search", adapter.search?.bind(adapter))(query, {
      limit: options.limit,
      noCache: options.noCache,
    })
  );

  if (allFailed(errors, successes.length)) {
    throw errors.length === 1
      ? new CliError(errors[0]!.error.code, errors[0]!.error.message, {
          statusCode: errors[0]!.error.statusCode,
          details: errors[0]!.error.details,
        })
      : new CliError("NETWORK_ERROR", "All sources failed while searching.", {
          details: { errors },
        });
  }

  const results = successes.flatMap((item) => item.value.results);
  const limit = options.limit ?? 10;
  const sliced = results.slice(0, Math.max(1, limit) * Math.max(1, successes.length));
  const first = successes[0]?.value;

  return {
    source: requestedSourceLabel(options.source),
    ...fanOutMeta(adapters, options.country),
    query: first?.query ?? query,
    totalEstimate: successes.reduce<number | null>((sum, item) => {
      if (item.value.totalEstimate === null) return sum;
      return (sum ?? 0) + item.value.totalEstimate;
    }, null),
    totalText: successes.length === 1 ? first?.totalText ?? null : null,
    count: sliced.length,
    fromCache: successes.every((item) => item.value.fromCache),
    results: sliced,
    errors,
  };
}

export async function getBookByIsbn(
  isbn: string,
  options: QuerySelectionOptions & { noCache?: boolean } = {},
  registry: AdapterRegistry = defaultRegistry
): Promise<IsbnLookupResult> {
  const normalized = normalizeIsbn(isbn);
  const adapters = registry.resolve({
    source: options.source,
    country: options.country,
    capability: "isbn",
  });
  const { successes, errors } = await fanOut(adapters, (adapter) =>
    requireMethod(adapter, "isbn", adapter.getByIsbn?.bind(adapter))(normalized, {
      noCache: options.noCache,
    })
  );

  if (allFailed(errors, successes.length)) {
    throw errors.length === 1
      ? new CliError(errors[0]!.error.code, errors[0]!.error.message, {
          statusCode: errors[0]!.error.statusCode,
          details: errors[0]!.error.details,
        })
      : new CliError("NOT_FOUND", `No book found with ISBN ${normalized}.`, {
          details: { isbn: normalized, errors },
        });
  }

  const books = successes.map((item) => item.value.book);
  const first = successes[0]!;

  return {
    source: requestedSourceLabel(options.source),
    ...fanOutMeta(adapters, options.country),
    fromCache: successes.every((item) => item.value.fromCache),
    book: first.value.book,
    books,
    errors,
  };
}

export async function checkBookStock(
  isbn: string,
  options: QuerySelectionOptions & {
    postalCode?: string;
    city?: string;
    province?: string;
    strictPostalCode?: boolean;
    limit?: number;
    noCache?: boolean;
  } = {},
  registry: AdapterRegistry = defaultRegistry
): Promise<StockResult> {
  const adapters = registry.resolve({
    source: options.source,
    country: options.country,
    capability: "stock",
    postalCode: options.postalCode,
  });
  const { successes, errors } = await fanOut(adapters, (adapter) =>
    requireMethod(adapter, "stock", adapter.getStock?.bind(adapter))(isbn, {
      postalCode: options.postalCode,
      city: options.city,
      province: options.province,
      strictPostalCode: options.strictPostalCode,
      limit: options.limit,
      noCache: options.noCache,
    })
  );

  if (allFailed(errors, successes.length)) {
    throw errors.length === 1
      ? new CliError(errors[0]!.error.code, errors[0]!.error.message, {
          statusCode: errors[0]!.error.statusCode,
          details: errors[0]!.error.details,
        })
      : new CliError("NETWORK_ERROR", "All sources failed while checking stock.", {
          details: { errors },
        });
  }

  const bookshops = successes.flatMap((item) => item.value.bookshops);
  const first = successes[0]!.value;
  const limit = options.limit ?? 20;

  return {
    source: requestedSourceLabel(options.source),
    ...fanOutMeta(adapters, options.country),
    isbn: first.isbn,
    isbnFormatted: first.isbnFormatted,
    title: first.title,
    bookUrl: first.bookUrl,
    filters: first.filters,
    totalBookshopsSpain: successes.reduce((sum, item) => sum + item.value.totalBookshopsSpain, 0),
    matchedCount: successes.reduce((sum, item) => sum + item.value.matchedCount, 0),
    fromCache: successes.every((item) => item.value.fromCache),
    bookshops: bookshops.slice(0, Math.max(1, limit) * Math.max(1, successes.length)),
    errors,
  };
}

export async function findBookstores(
  options: QuerySelectionOptions & {
    postalCode?: string;
    city?: string;
    province?: string;
    name?: string;
    limit?: number;
    noCache?: boolean;
  } = {},
  registry: AdapterRegistry = defaultRegistry
): Promise<BookstoreSearchResult> {
  const adapters = registry.resolve({
    source: options.source,
    country: options.country,
    capability: "bookstores",
    postalCode: options.postalCode,
  });
  const { successes, errors } = await fanOut(adapters, (adapter) =>
    requireMethod(adapter, "bookstores", adapter.listBookstores?.bind(adapter))({
      postalCode: options.postalCode,
      city: options.city,
      province: options.province,
      name: options.name,
      limit: options.limit,
      noCache: options.noCache,
    })
  );

  if (allFailed(errors, successes.length)) {
    throw errors.length === 1
      ? new CliError(errors[0]!.error.code, errors[0]!.error.message, {
          statusCode: errors[0]!.error.statusCode,
          details: errors[0]!.error.details,
        })
      : new CliError("NETWORK_ERROR", "All sources failed while listing bookstores.", {
          details: { errors },
        });
  }

  const bookstores = successes.flatMap((item) => item.value.bookstores);
  const first = successes[0]!.value;
  const limit = options.limit ?? 30;

  return {
    source: requestedSourceLabel(options.source),
    ...fanOutMeta(adapters, options.country),
    filters: first.filters,
    pageTitle: successes.length === 1 ? first.pageTitle : null,
    count: Math.min(bookstores.length, Math.max(1, limit) * Math.max(1, successes.length)),
    fromCache: successes.every((item) => item.value.fromCache),
    bookstores: bookstores.slice(0, Math.max(1, limit) * Math.max(1, successes.length)),
    errors,
  };
}

export function listSources(
  options: { country?: CountryInput } = {},
  registry: AdapterRegistry = defaultRegistry
): SourcesResult {
  const countries = parseCountryCodes(options.country);
  const sources = registry.listInfo(options.country);
  return { count: sources.length, sources, countries };
}

export function listCountries(registry: AdapterRegistry = defaultRegistry): CountriesResult {
  const byCountry = new Map<string, CountriesResult["countries"][number]>();

  for (const adapter of registry.list()) {
    for (const raw of adapter.countries) {
      const code = raw.trim().toUpperCase();
      if (!code) continue;
      const current = byCountry.get(code) ?? {
        code,
        name: countryDisplayName(code),
        adapters: [],
      };
      current.adapters.push({
        id: adapter.id,
        capabilities: { ...adapter.capabilities },
      });
      byCountry.set(code, current);
    }
  }

  const countries = [...byCountry.values()].sort((a, b) => a.code.localeCompare(b.code));
  return { count: countries.length, countries };
}

export async function runDoctor(
  options: QuerySelectionOptions = {},
  registry: AdapterRegistry = defaultRegistry,
  http: PoliteHttpClient = new PoliteHttpClient()
): Promise<DoctorReport> {
  const adapters = registry.resolveSources(options.source, options.country);
  const doctorAdapters = adapters.filter((adapter) => adapter.doctor);
  const { successes, errors } = await fanOut(doctorAdapters, (adapter) =>
    requireMethod(adapter, "search", adapter.doctor?.bind(adapter))()
  );

  const cache = await http.checkCacheStatus();
  const sources = successes.map((item) => item.value);
  const sourcesOk = sources.length > 0 && sources.every((report) => report.ok) && errors.length === 0;

  return {
    ok: sourcesOk && cache.writable,
    version: CLI_VERSION,
    nodeVersion: process.version,
    source: requestedSourceLabel(options.source),
    queriedSources: doctorAdapters.map((adapter) => adapter.id),
    countries: parseCountryCodes(options.country),
    cache,
    rateLimitMs: http.rateLimitMs,
    sources,
    errors,
  };
}
