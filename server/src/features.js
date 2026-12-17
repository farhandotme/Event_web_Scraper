export function eventAgeLimit(event) {
  if (event.age_limit?.trim()) return event.age_limit.trim().replace(/^entry allowed for /i, '');
  const policy = (event.sourceInfo ?? []).find(i => /\bage (?:restriction|limit|requirement)/i.test(i.label))?.value || '';
  const allAges = /\bguests of all ages are welcome\b|\bthis is an all[- ]ages (?:event|festival)\b/i.test(policy);
  if (allAges) return /guardian|parental consent/i.test(policy) ? 'All ages (guardian rules)' : 'All ages';
  const accompanied = policy.match(/^(?:attendees|guests|children) under (\d{1,2}) must\b[^.;]*\bbe accompanied by (?:a |an )?(?:parent|adult|guardian)/i);
  return accompanied ? `Under ${accompanied[1]} with guardian` : '';
}

export function eventFeatures(event) {
  const features = { outdoorEvent: false, smokingZone: false, kidsAllowed: false, wheelchairAccess: false, ...event.features };
  const amenities = (event.sourceInfo ?? []).filter(({ label }) => /^(facilities at the event|things to know)$/i.test(label))
    .map(({ value }) => value.trim());
  const age = eventAgeLimit(event);
  const minimum = age.match(/(?:ages?\s+)(\d+)\s*(?:\+|and (?:above|over))/i);
  if (/all ages/i.test(age) || amenities.some(s => /^kids allowed$/i.test(s))) features.kidsAllowed = true;
  if (minimum) features.kidsAllowed = Number(minimum[1]) < 18;
  if (/^Under (?:[1-9]|1[0-8]) with guardian$/i.test(age)) features.kidsAllowed = true;
  if (amenities.some(s => /^(?:limited |full(?:y)? )?wheelchair (?:accessibility|accessible|access available)$/i.test(s))) features.wheelchairAccess = true;
  if (amenities.some(s => /^(?:outdoor event|outdoor venue|open.air venue)\b/i.test(s))) features.outdoorEvent = true;
  if (amenities.some(s => /^(?:(?:designated )?smoking zone(?: available)?|smoking allowed (?:at|in) (?:dedicated|designated) zones?)$/i.test(s))) features.smokingZone = true;
  return features;
}
