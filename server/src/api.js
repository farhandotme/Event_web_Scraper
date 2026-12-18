// Maps a scraped event to your Event model (src/eventModel.js) and creates it.
import { createHash } from "node:crypto";
import { eventAgeLimit, eventFeatures } from "./features.js";

export const isObjectId = (value) =>
  typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A valid 24-character ObjectId made from the city name: no venue records needed, same city = same id. */
export function cityVenueId(city) {
  const key = String(city ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
  return createHash("sha256").update(`venue:${key}`).digest("hex").slice(0, 24);
}

function slugPart(text) {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function slugify(e) {
  const slug = slugPart([e.title, e.city, e.start_date].join(" "));
  if (slugPart(e.title) && slug.length <= 120) return slug;
  const suffix = createHash("sha256")
    .update(JSON.stringify([e.title, e.city, e.start_date]))
    .digest("hex")
    .slice(0, 12);
  return `${slug.slice(0, 107).replace(/-$/, "") || "event"}-${suffix}`;
}

function summaryOf(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  const sentence = clean.match(/^.{40,200}?[.!?](\s|$)/);
  return sentence ? sentence[0].trim() : cut(clean, 200);
}

/** The booking link buyers are sent to, with the platform's affiliate tracking added. */
export function affiliateLink(url, param) {
  if (!param) return url;
  const u = new URL(url);
  for (const [k, v] of new URLSearchParams(param)) u.searchParams.set(k, v);
  return u.href;
}

export function toPayload(e, sourceUrl, opts = {}) {
  if (!isObjectId(opts.venueId))
    throw new Error("Choose an existing venue from your app");
  return toDraft(e, sourceUrl, opts);
}

export function toDraft(e, sourceUrl, opts = {}) {
  if (opts.affiliatePlatformId && !isObjectId(opts.affiliatePlatformId))
    throw new Error("Invalid affiliate platform ID");
  const when = [
    e.start_date,
    e.start_time,
    e.end_date && `to ${e.end_date}`,
    e.end_time,
  ]
    .filter(Boolean)
    .join(" ");
  const venue = [e.venue_name, e.venue_address, e.city]
    .filter(Boolean)
    .join(", ");
  const tiers = (e.ticket_tiers ?? [])
    .map((t) => `${t.name}: ${e.currency} ${t.price}`.trim())
    .join("; ");
  // Your model has no field for dates or tickets, so they go in additionalInfo.
  const terms = (e.terms ?? []).join("\n");
  const additionalInfo = [
    ["Date and time", when],
    ["Venue", venue],
    ["Starting price", e.price_from && `${e.currency} ${e.price_from}`.trim()],
    ["Ticket types", tiers],
    ["Artists", (e.artists ?? []).join(", ")],
    ["Languages", (e.languages ?? []).join(", ")],
    ["Source page", sourceUrl],
    ["Source image", e.image_url],
    ["Displayed schedule", opts.listing?.schedule],
    ["Displayed venue", opts.listing?.venue],
    ["Displayed price", opts.listing?.displayedPrice],
    ["Additional terms", terms.length > 10000 ? terms.slice(9999) : ""],
    ...(e.sourceInfo ?? []).map(({ label, value }) => [label, value]),
  ]
    .filter(([, v]) => v)
    .flatMap(([label, value]) =>
      Array.from({ length: Math.ceil(value.length / 1000) }, (_, i) => ({
        label: cut(label, 100),
        value: value.slice(i * 1000, (i + 1) * 1000),
      })),
    );
  const link = affiliateLink(sourceUrl, opts.affiliateParam);
  if (link.length > 2048)
    throw new Error("The affiliate link exceeds the 2048 character limit");

  return {
    title: e.title,
    slug: slugify(e),
    summary: summaryOf(e.description || ""),
    description: e.description || "",
    category: e.category || "",
    venueId: isObjectId(opts.venueId) ? opts.venueId : null,
    categoryId: null,
    organizerId: null,
    status: opts.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT",
    ageLimit: cut(eventAgeLimit(e), 30),
    organizer: cut(e.organizer || "", 150),
    tags: [
      ...new Set(
        [e.category, ...(e.tags ?? []), ...(e.artists ?? [])].filter(Boolean),
      ),
    ],
    features: eventFeatures(e),
    filterTags: [...new Set(e.tags ?? [])],
    additionalInfo,
    terms: cut(terms, 10000),
    portraitBannerKey: null,
    landscapeBannerKeys: [],
    galleryKeys: [],
    imageKey: null,
    featured: false,
    trending: false,
    isPremium: false,
    premium: false,
    views: 0,
    affiliateClicks: 0,
    bookingFee: {
      name: "Booking Fee",
      kind: "FLAT",
      value: 0,
      applyOn: "PER_ORDER",
    },
    seoTitle: e.title,
    seoDescription: e.seoDescription || summaryOf(e.description || ""),
    affiliateUrl: link,
    affiliatePlatformId: opts.affiliatePlatformId || null,
  };
}

export async function createEvent(payload) {
  const { EVENT_API_URL, EVENT_API_TOKEN } = process.env;
  if (!EVENT_API_URL)
    throw new Error(
      "The event API is not configured. Set EVENT_API_URL on the importer server",
    );
  const res = await fetch(EVENT_API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "idempotency-key": payload.slug,
      ...(EVENT_API_TOKEN && { authorization: `Bearer ${EVENT_API_TOKEN}` }),
    },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.text();
  if (!res.ok)
    throw new Error(`Your event API rejected the request (HTTP ${res.status})`);
  if (res.status === 202)
    throw new Error(
      "Your event API accepted the request but has not confirmed creation",
    );
  if (!body.trim()) return null;
  let result;
  try {
    result = JSON.parse(body);
  } catch {
    throw new Error("Your event API did not return a JSON confirmation");
  }
  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    result.ok === false ||
    result.success === false ||
    result.error
  ) {
    throw new Error("Your event API did not confirm creation");
  }
  return result;
}
