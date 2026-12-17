import { load } from 'cheerio';
import { eventFeatures } from './features.js';

// District's public city listing URLs do not always set the location used to
// load more cards. Use its public picker before reading those listings.
export function districtListingCity(url) {
  const { hostname, pathname } = new URL(url);
  if (hostname !== 'www.district.in' && hostname !== 'district.in') return '';
  const city = pathname.match(/^\/events\/[^/]+-in-([a-z][a-z\d]*(?:-[a-z\d]+)*)-book-tickets\/?$/i)?.[1];
  return city?.replace(/-/g, ' ') ?? '';
}

export async function selectDistrictListingCity(page, city) {
  const headerButtons = page.locator('header button:visible');
  const headerLocation = headerButtons.filter({ hasText: /\S/ }).first();
  const expected = new RegExp(`^${city}$`, 'i');
  const selected = async () => (await headerLocation.innerText({ timeout: 12000 })).split('\n')[0].trim();
  const previous = await selected();
  if (expected.test(previous)) return previous;

  await headerLocation.click({ timeout: 6000 });
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search city, area or locality') });
  const search = picker.getByRole('textbox');
  await search.fill(city, { timeout: 12000 });
  const result = picker.getByRole('button').filter({ has: page.getByText(expected, { exact: true }) });
  await result.first().click({ timeout: 20000 });
  await picker.waitFor({ state: 'hidden', timeout: 15000 });
  await headerButtons.filter({ hasText: new RegExp(city, 'i') }).first().waitFor({ timeout: 15000 });
  const location = await selected();
  if (!expected.test(location)) throw new Error(`District selected ${location} instead of ${city}`);
  return location;
}


export function districtListingFacts(html, url) {
  const $ = load(html);
  const facts = new Map();
  const origin = new URL(url).origin;
  const category = $('h1,h2,h3,h4,p,span,div').toArray().filter(el => !$(el).children().length)
    .map(el => $(el).text().trim().match(/^All (.+) Events$/i)?.[1]).find(Boolean);
  $('a[href]').each((_, link) => {
    const title = $(link).find('h2, h3, h4, h5, h6').first();
    if (!title.length) return; // featured rail repeats the event with less information
    let target;
    try { target = new URL($(link).attr('href'), url); } catch { return; }
    if (target.origin !== origin) return;
    target.hash = '';
    const venue = title.next().text().trim();
    const displayedPrice = title.next().next().text().trim();
    const price = displayedPrice.match(/^(₹|[A-Z]{3})\s*([\d,]+(?:\.\d{1,2})?)(?:\s+onwards)?$/);
    const schedule = title.prev().text().trim();
    if (!schedule || !venue) return;
    facts.set(target.href, {
      title: title.text().trim(),
      schedule,
      ...(category && { category }),
      venue,
      city: venue.includes(',') ? venue.split(',').at(-1).trim() : '',
      displayedPrice,
      currency: price ? (price[1] === '₹' ? 'INR' : price[1]) : '',
      priceFrom: price ? price[2].replace(/,/g, '') : '',
    });
  });
  return facts;
}

// District publishes an Event and a FAQPage identified by the detail page URL.
export function districtPageData(html, url) {
  const target = new URL(url);
  if (!['district.in', 'www.district.in'].includes(target.hostname)) return null;
  const slug = target.pathname.split('/').filter(Boolean).at(-1);
  const $ = load(html);
  const chunks = [];
  for (const script of $('script:not([src])').toArray()) {
    const match = $(script).text().trim().match(/^self\.__next_f\.push\(([\s\S]+)\);?$/);
    if (!match) continue;
    try {
      const [type, text] = JSON.parse(match[1]);
      if (type === 1 && typeof text === 'string') chunks.push(text);
    } catch { /* non-data script */ }
  }
  function visit(node) {
    if (!node || typeof node !== 'object') return null;
    const data = node.eventData?.data;
    if (data?.slug && (data.slug === slug || data.slug + '-buy-tickets' === slug)) {
      return { ...data, displaySections: node.eventData.leftSectionComponent };
    }
    for (const value of Object.values(node)) {
      const result = visit(value);
      if (result) return result;
    }
    return null;
  }
  // React Flight text rows use a hex byte length and may contain newlines.
  // The JSON row following one starts immediately after those bytes.
  const stream = Buffer.from(chunks.join(''));
  const rows = new Map();
  let offset = 0;
  while (offset < stream.length) {
    const colon = stream.indexOf(58, offset);
    if (colon < 0) break;
    const id = stream.toString('ascii', offset, colon);
    if (stream[colon + 1] === 84) {
      const comma = stream.indexOf(44, colon + 2);
      const hex = stream.toString('ascii', colon + 2, comma);
      if (comma < 0 || !/^[0-9a-f]+$/i.test(hex)) break;
      offset = comma + 1 + parseInt(hex, 16);
      rows.set(id, stream.toString('utf8', comma + 1, offset));
      continue;
    }
    const newline = stream.indexOf(10, colon + 1);
    const end = newline < 0 ? stream.length : newline;
    const raw = stream.toString('utf8', colon + 1, end);
    offset = end + 1;
    try {
      rows.set(id, JSON.parse(raw));
    } catch { /* React module or control row */ }
  }
  for (const row of rows.values()) {
    const record = visit(row);
    if (!record) continue;
    // Public strings may be stored once and referenced by row ID and property path.
    const resolve = value => {
      const ref = typeof value === 'string' && value.match(/^\$([a-f0-9]+)(?::(.*))?$/i);
      if (!ref) return value;
      let result = rows.get(ref[1]);
      for (const key of ref[2]?.split(':') ?? []) result = result && Object.hasOwn(result, key) ? result[key] : undefined;
      return result ?? value;
    };
    return { ...record, terms: (Array.isArray(record.terms) ? record.terms : []).map(resolve),
      country: resolve(record.country), cover_image: resolve(record.cover_image), horizontal_cover_image: resolve(record.horizontal_cover_image),
      tagsV2: resolve(record.tagsV2), meta_description: resolve(record.meta_description) };
  }
  return null;
}

// Use that identity before combining the structured facts with the displayed sections.
export function districtDetail(page, url) {
  if (!['www.district.in', 'district.in'].includes(new URL(url).hostname)) return null;
  const nodes = (page.jsonLd ?? []).flatMap(raw => {
    try { const data = JSON.parse(raw); return [data['@graph'] ?? data].flat(); } catch { return []; }
  }).filter(node => node && [node.url, node['@id']].some(value => typeof value === 'string' && value.split('#')[0] === url.split('#')[0]));
  const event = nodes.find(node => /Event$/.test(node['@type']) && node.name && node.description);
  if (!event) return null;
  const data = page.districtData ?? {};
  const array = value => Array.isArray(value) ? value : [];
  const sourceText = value => typeof value === 'string' && !value.startsWith('$') ? value.trim() : '';
  const plain = value => load(String(value ?? ''), {}, false).text().replace(/\s+/g, ' ').trim();
  const lines = (page.detailText ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  const headings = ['About', 'Highlights', "Who\'s taking the stage", 'Gallery', 'Facilities at the event', 'Things to know', 'Organized by', 'Frequently asked questions', 'Terms and Conditions', 'Our Products'];
  const section = heading => {
    const start = lines.indexOf(heading);
    if (start < 0) return [];
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(line => headings.includes(line) || /^(View more|Show all photos|Book tickets|›)$/i.test(line));
    return rest.slice(0, end < 0 ? rest.length : end);
  };
  const info = [];
  const add = (label, value) => { if (value) info.push({ label, value: String(value).trim() }); };
  const faq = nodes.find(node => node['@type'] === 'FAQPage');
  for (const item of faq?.mainEntity ?? []) add(plain(item.name), plain(item.acceptedAnswer?.text));
  for (const label of ['Highlights', 'Facilities at the event', 'Things to know']) {
    for (const line of section(label)) add(label, line);
  }
  let terms = [];
  for (const text of page.expanded ?? []) {
    const [heading, ...body] = text.trim().split(/\n+/);
    const content = body.filter(s => s.trim() && s.trim() !== '•');
    if (/^terms (and|&) conditions$/i.test(heading.trim())) terms = content;
    else if (/^(facilities(?: at the event)?|things to know|schedule(?: & timeline)?)$/i.test(heading.trim())) {
      for (const line of content) add(heading.trim(), line);
    }
  }
  const loc = [event.location].flat()[0] ?? {};
  const address = loc.address ?? {};
  const venue = loc.name || '';
  const description = plain(event.description);
  const tags = array(data.tagsV2).map(t => sourceText(t?.display_name)).filter(Boolean);
  const category = page.listing?.category || tags[0];
  const country = typeof address === 'string' ? address.split(',').at(-1).trim() : address.addressCountry;
  const zones = array(data.country?.timezones);
  const zone = zones.length === 1 ? zones[0] : { IN: 'Asia/Kolkata', India: 'Asia/Kolkata', AE: 'Asia/Dubai', UAE: 'Asia/Dubai', 'United Arab Emirates': 'Asia/Dubai' }[country];
  const unannounced = /date(?: and time)? (?:to be announced|TBA|TBD)/i.test(page.listing?.schedule || lines.slice(0, 15).join(' '));
  function dateTime(value) {
    if (!value || unannounced) return ['', ''];
    if (/^\d{4}-\d\d-\d\d$/.test(value)) return [value, ''];
    if (!zone || !/(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return ['', ''];
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value)).map(p => [p.type, p.value]));
    return [`${parts.year}-${parts.month}-${parts.day}`, `${parts.hour}:${parts.minute}`];
  }
  const [start_date, start_time] = dateTime(event.startDate);
  const [end_date, end_time] = dateTime(event.endDate);
  if (!category || (!start_date && !unannounced)) return null;
  const sourceTerms = [array(data.terms), ...array(data.terms_v2).filter(t => t?.language === 'en').map(t => array(t.content))]
    .flat().map(sourceText).filter(Boolean);
  if (sourceTerms.length) terms = [...new Set(sourceTerms.map(plain))];
  const media = (label, value) => { if (typeof value === 'string' && /^https?:\/\//i.test(value)) add(label, value); };
  for (const section of array(data.displaySections)) {
    if (section.sectionId === 'photos') {
      for (const item of array(section.items)) media('Source gallery image', item?.image?.url);
    } else if (section.sectionId === 'parkRules') {
      for (const item of array(section.items)) add('Things to know', sourceText(item?.text));
    } else if (section.title?.text === 'Facilities at the event') {
      for (const group of array(section.sections).flatMap(s => array(s.groups))) {
        for (const item of array(group.items)) add('Facilities at the event', sourceText(item?.title?.label));
      }
    }
  }
  media('Source portrait banner', data.cover_image);
  media('Source landscape banner', data.horizontal_cover_image);
  for (const image of array(data.images)) media('Source gallery image', image?.xlarge || image?.large || image?.medium);
  for (const image of array(data.gallery)) media('Source gallery image', image);
  for (const show of array(data.venue?.shows)) {
    if (!unannounced && !show.is_hidden) add('Show time', sourceText(show.date_string));
  }
  const offers = [event.offers ?? []].flat();
  const tiers = offers.flatMap(o => o.offers ?? o).filter(o => o.name && o.price != null);
  for (const o of tiers) add('Ticket', [o.name, o.priceCurrency, o.price, o.availability?.split('/').pop()].filter(v => v != null && v !== '').join(' · '));
  add('Event status', event.eventStatus?.split('/').pop());
  const images = [event.image ?? []].flat().map(i => typeof i === 'string' ? i : i.url || i.contentUrl).filter(Boolean);
  for (const image of images.slice(1)) add('Source image', image);
  const amenities = info.filter(i => /facilities|things to know/i.test(i.label)).map(i => i.value);
  const age = amenities.find(line => /entry allowed|ages? (?:limit|restriction)/i.test(line)) || '';
  const features = eventFeatures({ age_limit: age, sourceInfo: info });
  const languages = [event.inLanguage ?? []].flat().filter(v => typeof v === 'string');
  const city = [address.addressLocality, data.venue?.id?.city, data.venue?.city, data.z_city_name, data.city]
    .map(sourceText).find(value => value && !/^pan[ -]india$/i.test(value)) || '';
  return { is_single_event: true, title: plain(event.name), description, category, start_date, start_time, end_date, end_time,
    venue_name: venue, venue_address: sourceText(data.venue?.id?.address) || (typeof address === 'string' ? address : [address.streetAddress, address.addressRegion, address.postalCode].filter(Boolean).join(', ')),
    city,
    organizer: [event.organizer ?? []].flat().map(o => o.name ?? '').filter(Boolean).join(', '),
    currency: offers[0]?.priceCurrency || '', price_from: String(offers[0]?.lowPrice ?? offers[0]?.price ?? ''),
    ticket_tiers: tiers.map(o => ({ name: o.name, price: String(o.price) })),
    artists: [event.performer ?? []].flat().map(o => o.name).filter(Boolean), languages, age_limit: age, image_url: images[0] || '',
    features, terms, tags, seoDescription: sourceText(data.meta_description), sourceInfo: [...new Map(info.map(i => [JSON.stringify(i), i])).values()], eventStatus: event.eventStatus || '' };
}
