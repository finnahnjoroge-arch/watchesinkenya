import dotenv from "dotenv";
import { MongoClient } from "mongodb";

dotenv.config({ path: ".env.local" });

const SOURCE = "entry";
const TARGET = process.env.MONGODB_DB_NAME;
const URI = process.env.MONGODB_URI;
const APPLY = process.argv.includes("--apply");

if (!URI || !TARGET) throw new Error("MONGODB_URI or MONGODB_DB_NAME missing in .env.local");
if (TARGET === SOURCE) throw new Error(`MONGODB_DB_NAME is still "${SOURCE}". Set a new name first.`);

const client = new MongoClient(URI, { serverSelectionTimeoutMS: 15000 });
try {
  await client.connect();
  const src = client.db(SOURCE);
  const dst = client.db(TARGET);

  const names = (await src.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((n) => !n.startsWith("system."));

  // Refuse to write into a database that already has data.
  for (const c of await dst.listCollections({}, { nameOnly: true }).toArray()) {
    const n = await dst.collection(c.name).countDocuments();
    if (n > 0) throw new Error(`Target "${TARGET}" is not empty (${c.name}: ${n} docs). Aborting.`);
  }

  console.log(`${APPLY ? "COPY" : "DRY RUN"}: "${SOURCE}" -> "${TARGET}"`);
  for (const name of names) {
    const total = await src.collection(name).countDocuments();
    console.log(`  ${name}: ${total} docs`);
    if (!APPLY) continue;

    const cursor = src.collection(name).find({});
    let batch = [];
    while (await cursor.hasNext()) {
      batch.push(await cursor.next());
      if (batch.length >= 500) {
        await dst.collection(name).insertMany(batch, { ordered: false });
        batch = [];
      }
    }
    if (batch.length) await dst.collection(name).insertMany(batch, { ordered: false });

    for (const idx of await src.collection(name).indexes()) {
      if (idx.name === "_id_") continue;
      const { key, v, ns, ...opts } = idx;
      try {
        await dst.collection(name).createIndex(key, opts);
      } catch (e) {
        console.warn(`  index ${idx.name} on ${name} skipped: ${e.message}`);
      }
    }
  }

  if (APPLY) {
    console.log("\nVerify:");
    for (const name of names) {
      const a = await src.collection(name).countDocuments();
      const b = await dst.collection(name).countDocuments();
      console.log(`  ${name}: ${a} -> ${b} ${a === b ? "OK" : "MISMATCH"}`);
    }
  } else {
    console.log("\nNothing written. Re-run with --apply to copy.");
  }
} finally {
  await client.close();
}
