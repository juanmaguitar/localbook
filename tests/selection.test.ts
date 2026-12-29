import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AdapterRegistry } from "../src/adapters/registry.js";
import type { BookstoreAdapter } from "../src/adapters/types.js";
import { parseCountryCodes } from "../src/core/countries.js";
import { listCountries, listSources, searchBooks } from "../src/core/query.js";
import { CliError } from "../src/core/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

function fakeAdapter(overrides: Partial<BookstoreAdapter> & Pick<BookstoreAdapter, "id">): BookstoreAdapter {
  return {
    name: overrides.name ?? overrides.id,
    homepage: overrides.homepage ?? `https://example.test/${overrides.id}`,
    countries: overrides.countries ?? ["ES"],
    capabilities: overrides.capabilities ?? {
      search: true,
      isbn: true,
      stock: true,
      bookstores: true,
    },
    ...overrides,
    search:
      overrides.search ??
      (async (query) => ({
        source: overrides.id,
        query,
        totalEstimate: 1,
        totalText: "1 result",
        count: 1,
        fromCache: true,
        results: [
          {
            source: overrides.id,
            title: `${overrides.id} book`,
            authors: ["Author"],
            publisher: "Pub",
            isbn: "9788420412146",
            isbnFormatted: "978-84-204-1214-6",
            price: 10,
            currency: "EUR",
            priceText: "10,00 €",
            availability: "Available",
            coverUrl: null,
            url: `https://example.test/${overrides.id}/book`,
          },
        ],
      })),
  };
}

function iberianRegistry(): AdapterRegistry {
  return new AdapterRegistry([
    fakeAdapter({ id: "spain-source", countries: ["ES"] }),
    fakeAdapter({ id: "lusophone-source", countries: ["PT", "FR"] }),
  ]);
}

test("country codes are case-insensitive and reject invalid values", () => {
  assert.deepEqual(parseCountryCodes("es"), ["ES"]);
  assert.deepEqual(parseCountryCodes("ES,pt"), ["ES", "PT"]);
  assert.deepEqual(parseCountryCodes(["fr", "PT"]), ["FR", "PT"]);

  assert.throws(() => parseCountryCodes("xyz"), (err: unknown) => {
    return err instanceof CliError && err.code === "INVALID_COUNTRY";
  });
  assert.throws(() => parseCountryCodes("E"), (err: unknown) => {
    return err instanceof CliError && err.code === "INVALID_COUNTRY";
  });
  assert.throws(() => parseCountryCodes("ZZ"), (err: unknown) => {
    return err instanceof CliError && err.code === "INVALID_COUNTRY";
  });
  for (const input of ["EU", "UN", "UK", "ES,EU"]) {
    assert.throws(() => parseCountryCodes(input), (err: unknown) => {
      return err instanceof CliError && err.code === "INVALID_COUNTRY";
    });
  }
});

test("registry filters by country, multi-source list, and intersection", () => {
  const registry = iberianRegistry();

  assert.deepEqual(
    registry.resolve({ source: "all", country: "es", capability: "search" }).map((adapter) => adapter.id),
    ["spain-source"]
  );
  assert.deepEqual(
    registry.resolve({ source: "all", country: "PT,fr", capability: "search" }).map((adapter) => adapter.id),
    ["lusophone-source"]
  );
  assert.deepEqual(
    registry
      .resolve({ source: "spain-source,lusophone-source", capability: "search" })
      .map((adapter) => adapter.id),
    ["spain-source", "lusophone-source"]
  );
  assert.deepEqual(
    registry
      .resolve({ source: ["spain-source", "lusophone-source"], country: "fr", capability: "search" })
      .map((adapter) => adapter.id),
    ["lusophone-source"]
  );
  assert.deepEqual(
    registry
      .resolve({ source: "spain-source,lusophone-source", country: "ES", capability: "search" })
      .map((adapter) => adapter.id),
    ["spain-source"]
  );
});

test("empty source/country intersection is NO_MATCHING_SOURCE and unknown ids stay UNKNOWN_SOURCE", () => {
  const registry = iberianRegistry();

  assert.throws(
    () => registry.resolve({ source: "spain-source", country: "pt", capability: "search" }),
    (err: unknown) => {
      return (
        err instanceof CliError &&
        err.code === "NO_MATCHING_SOURCE" &&
        Array.isArray(err.details?.requestedSources) &&
        (err.details?.requestedSources as string[]).includes("spain-source") &&
        Array.isArray(err.details?.requestedCountries) &&
        (err.details?.requestedCountries as string[]).includes("PT") &&
        Array.isArray(err.details?.availableSources)
      );
    }
  );

  assert.throws(() => registry.resolve({ source: "all", country: "de", capability: "search" }), (err: unknown) => {
    return err instanceof CliError && err.code === "NO_MATCHING_SOURCE";
  });

  assert.throws(
    () => registry.resolve({ source: "spain-source,missing-source", capability: "search" }),
    (err: unknown) => err instanceof CliError && err.code === "UNKNOWN_SOURCE"
  );
});

test("search fan-out records resolved sources and applied country filter", async () => {
  const registry = iberianRegistry();
  const res = await searchBooks("don quijote", { source: "all", country: "es", limit: 5 }, registry);

  assert.equal(res.source, "all");
  assert.deepEqual(res.sources, ["spain-source"]);
  assert.deepEqual(res.countries, ["ES"]);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0]?.source, "spain-source");
});

test("listSources --country and listCountries describe coverage", () => {
  const registry = iberianRegistry();

  const spain = listSources({ country: "es" }, registry);
  assert.equal(spain.count, 1);
  assert.equal(spain.sources[0]?.id, "spain-source");
  assert.deepEqual(spain.countries, ["ES"]);
  assert.deepEqual(spain.sources[0]?.countries, ["ES"]);

  const none = listSources({ country: "de" }, registry);
  assert.equal(none.count, 0);

  const coverage = listCountries(registry);
  assert.equal(coverage.count, 3);
  assert.deepEqual(
    coverage.countries.map((country) => country.code),
    ["ES", "FR", "PT"]
  );
  const spainCoverage = coverage.countries.find((country) => country.code === "ES");
  assert.equal(spainCoverage?.name, "Spain");
  assert.equal(spainCoverage?.adapters[0]?.id, "spain-source");
  assert.equal(spainCoverage?.adapters[0]?.capabilities.search, true);

  const france = coverage.countries.find((country) => country.code === "FR");
  assert.equal(france?.name, "France");
  assert.deepEqual(
    france?.adapters.map((adapter) => adapter.id),
    ["lusophone-source"]
  );
});

test("CLI countries, sources --country, INVALID_COUNTRY, and NO_MATCHING_SOURCE", () => {
  const countries = spawnSync("npx", ["tsx", "src/cli.ts", "countries", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(countries.status, 0, countries.stderr);
  const coverage = JSON.parse(countries.stdout) as {
    countries: Array<{ code: string; name: string; adapters: Array<{ id: string }> }>;
  };
  const spain = coverage.countries.find((country) => country.code === "ES");
  assert.ok(spain);
  assert.equal(spain?.name, "Spain");
  assert.ok(spain?.adapters.some((adapter) => adapter.id === "todostuslibros"));

  const sources = spawnSync("npx", ["tsx", "src/cli.ts", "sources", "--country", "es", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(sources.status, 0, sources.stderr);
  const listed = JSON.parse(sources.stdout) as { sources: Array<{ id: string }>; countries: string[] };
  assert.ok(listed.sources.some((source) => source.id === "todostuslibros"));
  assert.deepEqual(listed.countries, ["ES"]);

  const invalid = spawnSync(
    "npx",
    ["tsx", "src/cli.ts", "search", "quijote", "--country", "xyz", "--json"],
    { cwd: repoRoot, encoding: "utf8" }
  );
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /INVALID_COUNTRY/);
  assert.equal(invalid.stdout.trim(), "");

  const unmatched = spawnSync(
    "npx",
    ["tsx", "src/cli.ts", "search", "quijote", "--country", "fr", "--json"],
    { cwd: repoRoot, encoding: "utf8" }
  );
  assert.notEqual(unmatched.status, 0);
  assert.match(unmatched.stderr, /NO_MATCHING_SOURCE/);
  assert.match(unmatched.stderr, /todostuslibros/);
  assert.equal(unmatched.stdout.trim(), "");
});
