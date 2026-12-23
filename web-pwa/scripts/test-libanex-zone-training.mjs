import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = process.cwd();
const mocks = {
  prisma: {
    zone: { findMany: async () => [] },
    zoneMapping: { findMany: async () => [] },
  },
  libanexGet: async () => ({
    data: [],
    pagination: { total: 0, returned: 0 },
  }),
};
globalThis.__libanexZoneTrainingTestMocks = mocks;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/prisma") {
      return { url: "mock:libanex-prisma", shortCircuit: true };
    }
    if (specifier === "@/lib/libanexSync") {
      return { url: "mock:libanex-api", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      return {
        url: pathToFileURL(path.join(ROOT, `${specifier.slice(2)}.ts`)).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:libanex-prisma") {
      return {
        format: "module",
        source: "export default globalThis.__libanexZoneTrainingTestMocks.prisma;",
        shortCircuit: true,
      };
    }
    if (url === "mock:libanex-api") {
      return {
        format: "module",
        source: `export const libanexGet = (...args) =>
          globalThis.__libanexZoneTrainingTestMocks.libanexGet(...args);`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  MIN_ZONE_TRAINING_VOTES,
  aggregateZoneTrainingVotes,
  toZoneTrainingPreview,
} = await import("../lib/zoneTraining.ts");
const {
  applyLibanexZoneTraining,
  localityFromLibanexOrder,
  previewLibanexZoneTraining,
  ZoneTrainingInputError,
} = await import("../lib/libanexZoneTraining.ts");

const zones = [
  { id: "z1", name: "Zone 1" },
  { id: "z2", name: "Zone 2" },
  { id: "99", name: "99" },
];
const vote = (address, zoneName, displayAddress = address) => ({
  address,
  displayAddress,
  normalizedAddress: address.toLowerCase(),
  zoneName,
});
const existing = (overrides = {}) => ({
  id: "mapping-1",
  rawAddress: "Beirut",
  normalizedAddress: "beirut",
  zoneId: "z2",
  occurrenceCount: 8,
  isVerified: false,
  updatedAt: 1000,
  ...overrides,
});

function aggregate(rows, mappings = [], scope = "scope-a") {
  return aggregateZoneTrainingVotes(rows, zones, mappings, scope);
}

function mockDatabase({
  mappings = [],
  zones: currentZones = zones,
  beforeUpdate,
} = {}) {
  const created = [];
  const updated = [];
  const current = mappings.map((mapping) => ({ ...mapping, updatedAt: new Date(mapping.updatedAt) }));
  const prisma = mocks.prisma;
  prisma.zone.findMany = async () => currentZones.map(({ id, name }) => ({ id, name }));
  prisma.zoneMapping.findMany = async () =>
    current.map((mapping) => ({ ...mapping }));
  prisma.$transaction = async (callback) =>
    callback({
      zone: prisma.zone,
      zoneMapping: {
        findMany: async () => current.map((mapping) => ({ ...mapping })),
        create: async ({ data }) => {
          created.push(data);
          current.push({ ...data, updatedAt: new Date(5000) });
          return data;
        },
        updateMany: async ({ where, data }) => {
          beforeUpdate?.();
          const index = current.findIndex(
            (mapping) =>
              mapping.id === where.id &&
              mapping.rawAddress === where.rawAddress &&
              mapping.zoneId === where.zoneId &&
              mapping.occurrenceCount === where.occurrenceCount &&
              mapping.isVerified === where.isVerified &&
              mapping.updatedAt.getTime() === where.updatedAt.getTime(),
          );
          if (index < 0) return { count: 0 };
          const previous = current[index];
          current[index] = {
            ...previous,
            ...data,
            occurrenceCount: previous.occurrenceCount + data.occurrenceCount.increment,
            updatedAt: new Date(5000),
          };
          updated.push({ where, data });
          return { count: 1 };
        },
      },
    });
  return { created, updated, current };
}

function mockOrders(orders) {
  mocks.libanexGet = async (endpoint, params) => {
    assert.equal(endpoint, "orders.php");
    const offset = Number(params.offset);
    const limit = Number(params.limit);
    const data = orders.slice(offset, offset + limit);
    return {
      data,
      pagination: { total: orders.length, returned: data.length },
    };
  };
}

test("requires three votes and a strict majority", () => {
  assert.equal(MIN_ZONE_TRAINING_VOTES, 3);
  const twoVotes = aggregate([
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
  ]);
  assert.equal(twoVotes.proposals.length, 0);
  assert.equal(twoVotes.belowThreshold.length, 1);

  const majority = aggregate([
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 2"),
  ]);
  assert.equal(majority.proposals.length, 1);
  assert.equal(majority.proposals[0].votes, 3);
  assert.equal(majority.proposals[0].totalVotes, 4);

  const notMajority = aggregate([
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 2"),
    vote("Beirut", "Zone 2"),
    vote("Beirut", "Zone 2"),
  ]);
  assert.equal(notMajority.proposals.length, 0);
  assert.equal(notMajority.conflicts.length, 1);
});

test("returns ties and mixed-zone conflicts without proposals", () => {
  const tied = aggregate([
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 2"),
    vote("Beirut", "Zone 2"),
    vote("Beirut", "Zone 2"),
  ]);
  assert.equal(tied.proposals.length, 0);
  assert.equal(tied.conflicts.length, 1);
  assert.match(tied.conflicts[0].reason, /tied/);

  const mixed = aggregate([
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 2"),
  ]);
  assert.equal(mixed.proposals[0].voteBreakdown.length, 2);
  assert.equal(mixed.conflicts.length, 0);
});

test("binds review keys to seller scope and complete mapping state", () => {
  const rows = [
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
  ];
  const first = aggregate(rows, [existing()], "scope-a");
  const otherScope = aggregate(rows, [existing()], "scope-b");
  const changedRaw = aggregate(rows, [existing({ rawAddress: "Changed" })], "scope-a");
  const changedTime = aggregate(rows, [existing({ updatedAt: 2000 })], "scope-a");
  assert.notEqual(first.proposals[0].key, otherScope.proposals[0].key);
  assert.notEqual(first.proposals[0].key, changedRaw.proposals[0].key);
  assert.notEqual(first.proposals[0].key, changedTime.proposals[0].key);
});

test("classifies create, update, unchanged, and protected mappings", () => {
  const rows = [
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
    vote("Beirut", "Zone 1"),
  ];
  assert.equal(aggregate(rows).proposals[0].action, "create");
  assert.equal(aggregate(rows, [existing()]).proposals[0].action, "update");
  assert.equal(
    aggregate(rows, [existing({ zoneId: "z1", isVerified: true })]).proposals[0]
      .action,
    "unchanged",
  );
  assert.equal(aggregate(rows, [existing({ isVerified: true })]).proposals[0].action, "protected");
});

test("browser preview DTO excludes internal addresses and mapping timestamps", () => {
  const internal = aggregate([
    vote("Beirut", "Zone 1", "Beirut"),
    vote("Beirut", "Zone 1", "Beirut"),
    vote("Beirut", "Zone 1", "Beirut"),
  ], [existing()]);
  const preview = toZoneTrainingPreview({
    ...internal,
    stats: {
      ...internal.stats,
      sellersScanned: 1,
      ordersFetched: 3,
      orderLimitReached: false,
    },
    warnings: [],
    sellerIds: ["seller-1"],
    orderLimit: 10000,
  });
  const serialized = JSON.stringify(preview);
  assert.equal("normalizedAddress" in preview.proposals[0], false);
  assert.equal("storageAddress" in preview.proposals[0], false);
  assert.equal("existingRawAddress" in preview.proposals[0], false);
  assert.equal("existingUpdatedAt" in preview.proposals[0], false);
  assert.equal("sellerIds" in preview, false);
  assert.equal("orderLimit" in preview, false);
  assert.equal(preview.proposals[0].existingMappingId, "mapping-1");
  assert.doesNotMatch(serialized, /Street|rawAddress|updatedAt/);
  assert.match(serialized, /Beirut/);
});

test("uses a safe explicit city and rejects digits, junk, and long addresses", () => {
  assert.equal(localityFromLibanexOrder({ city: "  Beirut  ", address: "Street 12" }), "Beirut");
  assert.equal(localityFromLibanexOrder({ city: "Unknown", address: "Street 12" }), "");
  assert.equal(localityFromLibanexOrder({ city: 42, address: null }), "");
  assert.equal(localityFromLibanexOrder({ city: "a".repeat(50), address: "" }), "");
});

test("preview filters fallback/unknown zones and caps fetched orders", async () => {
  mockDatabase();
  const orders = Array.from({ length: 5 }, (_, index) => ({
    order_id: String(index + 1),
    city: "Beirut",
    address: `Street ${index + 1}`,
    zone: index === 0 ? "99" : index === 1 ? "Not a zone" : "Zone 1",
  }));
  mockOrders(orders);
  const result = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(result.mode, "preview");
  assert.equal(result.preview.stats.ordersFetched, 3);
  assert.equal(result.preview.stats.orderLimitReached, true);
  assert.equal(result.preview.proposals.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /storageAddress|Street 2/);
});

test("apply rejects invalid input and stale or protected proposals", async () => {
  await assert.rejects(
    applyLibanexZoneTraining({
      sellerIds: [],
      proposalKeys: ["key"],
      allowVerifiedOverwrite: false,
    }),
    ZoneTrainingInputError,
  );

  mockDatabase({ mappings: [existing({ isVerified: true })] });
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  const protectedKey = preview.preview.proposals[0].key;
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-1"],
    proposalKeys: [protectedKey],
    orderLimit: 3,
    allowVerifiedOverwrite: false,
  });
  assert.equal(result.created, 0);
  assert.equal(result.updated, 0);
  assert.deepEqual(result.skipped, [protectedKey]);
  assert.match(result.warnings.join(" "), /protected/);
});

test("apply writes only reviewed create/update proposals in a transaction", async () => {
  const database = mockDatabase();
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  const key = preview.preview.proposals[0].key;
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-1"],
    proposalKeys: [key],
    orderLimit: 3,
    allowVerifiedOverwrite: false,
  });
  assert.equal(result.created, 1);
  assert.equal(result.updated, 0);
  assert.equal(database.created.length, 1);
  assert.equal(database.created[0].zoneId, "z1");
  assert.equal(database.created[0].occurrenceCount, 3);
  assert.equal(database.created[0].isVerified, true);
  assert.equal(database.created[0].rawAddress, "Beirut");
});

test("apply updates an unverified mapping and verifies it", async () => {
  const database = mockDatabase({ mappings: [existing()] });
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  assert.equal(preview.preview.proposals[0].action, "update");
  const key = preview.preview.proposals[0].key;
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-1"],
    proposalKeys: [key],
    orderLimit: 3,
    allowVerifiedOverwrite: false,
  });
  assert.equal(result.updated, 1);
  assert.equal(database.updated.length, 1);
  assert.equal(database.current[0].zoneId, "z1");
  assert.equal(database.current[0].isVerified, true);
  assert.equal(database.current[0].occurrenceCount, 11);
});

test("apply revalidates unchanged mappings without writing", async () => {
  const database = mockDatabase({
    mappings: [existing({ zoneId: "z1", isVerified: true })],
  });
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  assert.equal(preview.preview.proposals[0].action, "unchanged");
  const key = preview.preview.proposals[0].key;
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-1"],
    proposalKeys: [key],
    orderLimit: 3,
    allowVerifiedOverwrite: false,
  });
  assert.equal(result.unchanged, 1);
  assert.equal(result.updated, 0);
  assert.equal(database.updated.length, 0);
  assert.equal(database.created.length, 0);
});

test("apply rejects a review key from a different seller scope", async () => {
  mockDatabase();
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  const key = preview.preview.proposals[0].key;
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-2"],
    proposalKeys: [key],
    orderLimit: 3,
    allowVerifiedOverwrite: false,
  });
  assert.equal(result.created, 0);
  assert.equal(result.updated, 0);
  assert.deepEqual(result.skipped, [key]);
  assert.match(result.warnings.join(" "), /outside the current fetch scope/);
});

test("compare-and-swap retries safely and skips the changed mapping", async () => {
  let changed = false;
  const database = mockDatabase({
    mappings: [existing()],
    beforeUpdate: () => {
      if (changed) return;
      changed = true;
      database.current[0].rawAddress = "Concurrent label";
    },
  });
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  const key = preview.preview.proposals[0].key;
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-1"],
    proposalKeys: [key],
    orderLimit: 3,
    allowVerifiedOverwrite: false,
  });
  assert.equal(changed, true);
  assert.equal(result.updated, 0);
  assert.equal(database.updated.length, 0);
  assert.deepEqual(result.skipped, [key]);
  assert.match(result.warnings.join(" "), /changed or became invalid/);
});

test("apply skips a proposal when its reviewed mapping changed", async () => {
  const mapping = existing({ isVerified: true, zoneId: "z1" });
  const database = mockDatabase({ mappings: [mapping] });
  mockOrders([
    { order_id: "1", city: "Beirut", address: "Street 1", zone: "Zone 1" },
    { order_id: "2", city: "Beirut", address: "Street 2", zone: "Zone 1" },
    { order_id: "3", city: "Beirut", address: "Street 3", zone: "Zone 1" },
  ]);
  const preview = await previewLibanexZoneTraining({
    sellerIds: ["seller-1"],
    orderLimit: 3,
  });
  assert.equal(preview.mode, "preview");
  const key = preview.preview.proposals[0].key;
  database.current[0].rawAddress = "Concurrent label";
  const result = await applyLibanexZoneTraining({
    sellerIds: ["seller-1"],
    proposalKeys: [key],
    orderLimit: 3,
    allowVerifiedOverwrite: true,
  });
  assert.equal(result.updated, 0);
  assert.equal(database.updated.length, 0);
  assert.deepEqual(result.skipped, [key]);
  assert.match(result.warnings.join(" "), /stale|changed|invalid/);
});
