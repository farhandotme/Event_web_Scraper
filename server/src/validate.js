const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const realDate = (d) => DATE.test(d) && !Number.isNaN(Date.parse(d)) &&
  new Date(d).toISOString().startsWith(d);

/** Returns a list of problems. An event with any problem is never sent to the API. */
export function validate(e, pageText, today = new Date().toLocaleDateString('en-CA')) {
  const problems = [];
  if (/EventCancelled$/i.test(e.eventStatus)) problems.push('The source marks this event as cancelled');
  if (!e.is_single_event) problems.push('This page is not a single event');
  const needed = { title: 'the event title', description: 'a description', category: 'the category', start_date: 'the start date', city: 'the city' };
  for (const [f, label] of Object.entries(needed)) {
    if (!e[f]?.trim()) problems.push(`Add ${label}`);
  }
  for (const f of ['start_date', 'end_date']) {
    if (e[f] && !realDate(e[f])) problems.push(`${f === 'start_date' ? 'Start' : 'End'} date must look like 2026-12-30 (now: ${e[f]})`);
  }
  for (const f of ['start_time', 'end_time']) {
    if (e[f] && !TIME.test(e[f])) problems.push(`${f === 'start_time' ? 'Start' : 'End'} time must look like 21:30 (now: ${e[f]})`);
  }
  const last = e.end_date || e.start_date;
  if (realDate(last) && last < today) problems.push('This event has already happened');
  if (e.end_date && e.start_date && e.end_date < e.start_date) problems.push('The end date is before the start date');

  // Guard against invented prices: every price must appear on the page.
  // pageText is null after a person has edited and checked the event.
  const digits = pageText?.replace(/(\d),(?=\d)/g, '$1');
  for (const p of [e.price_from, ...e.ticket_tiers.map((t) => t.price)].filter(Boolean)) {
    if (!/^\d+(\.\d+)?$/.test(p)) problems.push(`Price must be digits only (now: ${p})`);
    else if (pageText !== null && !new RegExp(`(?<![\\d.])${p.replace('.', '\\.')}(?!\\d)`).test(digits)) {
      problems.push(`Price ${p} was not found on the source page. Check it, then save the event to confirm it`);
    }
  }
  return problems;
}
