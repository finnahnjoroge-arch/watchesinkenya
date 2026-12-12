import { getProductsCollection } from "@/lib/productsDb";
import { connectDB } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

function stripHtml(html: string): string {
  if (!html) return "";
  let text = html.replace(/<tr[^>]*>/gi, "\n").replace(/<\/tr>/gi, "");
  text = text.replace(/<th[^>]*>/gi, "• ").replace(/<\/th>/gi, ": ");
  text = text.replace(/<td[^>]*>/gi, "").replace(/<\/td>/gi, " ");
  text = text.replace(/<br\s*[\/]?>/gi, "\n");
  text = text.replace(/<\/p>/gi, "\n");
  text = text.replace(/<li[^>]*>/gi, "• ");
  text = text.replace(/<\/li>/gi, "\n");
  text = text.replace(/<[^>]+>/g, " ");
  return text
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}


function parseImageUrls(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(",");
  return items
    .map((item) => {
      // WebToffee format: "https://url.jpg ! alt : X ! title : Y ! desc : ! caption :"
      const match = item.trim().match(/^(https?:\/\/[^\s!]+)/);
      return match?.[1]?.trim() ?? "";
    })
    .filter(Boolean);
}

const SKIP_CATS = new Set(["uncategorized", "all products"]);
const catCache = new Map<string, ObjectId>();
const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, " ").trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slugifyCat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

// "Smartphones > Samsung Phones|Smartphones": links every level of every path (most
// specific first) and creates missing categories under the right parent.
async function resolveCategoryIds(
  categoryString: string | string[] | undefined,
  db: import("mongodb").Db
): Promise<ObjectId[]> {
  if (!categoryString) return [];
  const raw = Array.isArray(categoryString) ? categoryString.join("|") : String(categoryString);
  const col = db.collection("categories");
  const depthOf = new Map<string, number>();
  for (const part of decodeEntities(raw).split("|")) {
    let path = part.split(">").map((s) => s.trim()).filter((s) => s && !SKIP_CATS.has(s.toLowerCase()));
    path = path.filter((s, i) => i === 0 || s.toLowerCase() !== path[i - 1]!.toLowerCase());
    let parentId: ObjectId | null = null;
    let key = "";
    for (let i = 0; i < path.length; i++) {
      const name = path[i]!;
      key += (i ? " > " : "") + name.toLowerCase();
      let id = catCache.get(key);
      if (!id) {
        const existing = await col.findOne({
          parent: parentId,
          deletedAt: null,
          $or: [name, name.replace(/&/g, "&amp;")].map((n) => ({ name: { $regex: `^${escapeRe(n)}$`, $options: "i" } })),
        });
        if (existing) {
          id = existing._id as ObjectId;
        } else {
          let slug = slugifyCat(name) || "category";
          if (i > 0 && (await col.findOne({ slug }, { projection: { _id: 1 } }))) slug = `${slugifyCat(path[i - 1]!)}-${slug}`;
          const root = slug;
          for (let n = 2; await col.findOne({ slug }, { projection: { _id: 1 } }); n++) slug = `${root}-${n}`;
          const now = new Date();
          id = (await col.insertOne({ name, slug, title: name, parent: parentId, createdAt: now, updatedAt: now })).insertedId;
        }
        catCache.set(key, id);
      }
      depthOf.set(id.toString(), i);
      parentId = id;
    }
  }
  return [...depthOf.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => new ObjectId(id));
}


function sanitizeContent(text: string): string {
  if (!text) return text;
  let result = text;

  // Replace 254mobiles brand name with Kings Tech (never inside a domain/URL)
  result = result.replace(/254[\s-]?mobiles(?!\.co\.ke)/gi, "Kings Tech");

  // Replace old phone number with new one
  result = result.replace(/\+?254[\s]?111[\s]?503[\s]?604/g, "254 142 652 388");

  // Replace 3rd Floor with 6th Floor in address context
  result = result.replace(/3rd Floor/gi, "6th Floor");

  // Point text links to our domain; keep image/media URLs (wp-content) on the origin
  result = result.replace(
    /(\bhref\s*=\s*["'])https?:\/\/(?:www\.)?254-?mobiles\.co\.ke(?!\/wp-content\/)/gi,
    "$1https://kings-techs.co.ke"
  );

  // WordPress product pages live under /buy/, ours under /product/
  result = result.replace(
    /(\bhref\s*=\s*["']https:\/\/kings-techs\.co\.ke)\/buy\//gi,
    "$1/product/"
  );

  // Rewrite visible URL text (between tags only, never attributes); media URLs stay on origin
  const fixText = (t: string) =>
    t
      .replace(/https?:\/\/(?:www\.)?254-?mobiles\.co\.ke(?!\/wp-content\/)/gi, "https://kings-techs.co.ke")
      .replace(/(https:\/\/kings-techs\.co\.ke)\/buy\//gi, "$1/product/");
  result = result.replace(/>([^<]+)</g, (_m, t) => ">" + fixText(t) + "<");
  result = result.replace(/^([^<]+)/, (_m, t) => fixText(t));

  return result;
}

export const maxDuration = 120;
 // allow long imports

export async function POST(req: NextRequest) {
  let products: any[];
  try {
    const body = await req.json();
    products = body.products;
    if (!Array.isArray(products) || products.length === 0) {
      return NextResponse.json({ success: false, error: "No products in request" }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  let collection;
  try {
    collection = await getProductsCollection();
  } catch {
    return NextResponse.json({ success: false, error: "Database connection failed" }, { status: 500 });
  }

  let imported = 0, updated = 0, skipped = 0;
  catCache.clear();
  const errors: { sku: string; message: string }[] = [];

  for (const product of products) {
    const sku = (product.sku || "").trim();
    if (!sku) { skipped++; continue; }

    if (!product.name || product.name.trim() === "") product.name = sku;

    const rawShortDesc = product.shortDescription || product.post_excerpt || "";
    const keyFeatures = sanitizeContent(rawShortDesc);
    const regularPrice = Number(product.regularPrice) || 0;
    const salePrice = Number(product.salePrice) || 0;
    const price = salePrice > 0 ? salePrice : regularPrice;
    const compareAtPrice = regularPrice > 0 ? regularPrice : 0;
    const rawImageStr = typeof product.images === "string"
      ? product.images
      : product.images;
    const parsedImages = parseImageUrls(rawImageStr);

    let resolvedCategories: ObjectId[] = [];
    try {
      const db = await connectDB();
      const rawCats = product["tax:product_cat"]
        || (Array.isArray(product.categories) ? product.categories.join("|") : product.categories);
      resolvedCategories = await resolveCategoryIds(rawCats, db);
    } catch (err) { console.error("[import] category linking failed for", sku, err); }

    const enrichedProduct = {
      ...product,
      shortDescription: rawShortDesc,
      description: sanitizeContent(product.description || product.post_content || ""),
      keyFeatures,
      features: keyFeatures,
      regularPrice,
      salePrice,
      price,
      compareAtPrice,
      images: parsedImages.length > 0 ? parsedImages : (product.images || []),
      ...(resolvedCategories.length > 0 ? { categories: resolvedCategories } : {}),
      status: product.published === 1 || product.published === "1" || product.published === "Published" ? "active" : "draft",
      stock: (product.stock != null && product.stock !== "" ? Number(product.stock) : 1000),
      updatedAt: new Date(),
    };

    try {
      if (resolvedCategories.length === 0) delete enrichedProduct.categories; // never wipe existing links
      const result = await collection.updateOne(
        { sku },
        { $set: enrichedProduct, $setOnInsert: { createdAt: new Date() } },
        { upsert: true },
      );
      if (result.upsertedCount > 0) imported++;
      else updated++;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Unknown error";
      errors.push({ sku, message });
    }
  }

  return NextResponse.json({ success: true, imported, updated, skipped, errors });
}
