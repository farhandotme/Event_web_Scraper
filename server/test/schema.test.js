import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { eventModel } from '../src/eventModel.js';
import { toPayload, toDraft } from '../src/api.js';
import { eventAgeLimit, eventFeatures } from '../src/features.js';

const event = {
  is_single_event: true, title: 'Home Festival | 2026', description: 'Two days of music in Goa. Gates open at 2 PM.',
  category: 'Music', start_date: '2026-12-29', start_time: '14:00', end_date: '2026-12-30', end_time: '',
  venue_name: 'Vagator Hills', venue_address: '', city: 'Goa', price_from: '3999', currency: 'INR',
  ticket_tiers: [{ name: 'General', price: '3999' }], artists: ['Karan Aujla'], languages: [],
  age_limit: 'Ages 5 and above, entry only with a ticket for everyone', image_url: '', organizer: 'Team Innovation', terms: ['No pets'],
};
const venueId = 'a'.repeat(24);

test('maps the published entry age and dedicated facilities into schema flags', () => {
  const faq = { sourceInfo: [{ label: 'Is there an age restriction for the event?',
    value: 'Attendees under 16 must have parental consent and be accompanied by a parent/guardian.' }] };
  assert.equal(eventAgeLimit(faq), 'Under 16 with guardian');
  assert.equal(eventFeatures(faq).kidsAllowed, true);
  const sourceInfo = ['Fully wheelchair accessible', 'Smoking allowed at dedicated zones', 'Outdoor venue with seating']
    .map(value => ({ label: 'Things to know', value }));
  assert.deepEqual(eventFeatures({ age_limit: 'Entry allowed for ages 7 and above', sourceInfo }),
    { wheelchairAccess: true, outdoorEvent: true, kidsAllowed: true, smokingZone: true });
  assert.equal(eventFeatures({ age_limit: 'Entry allowed for ages 18 and above' }).kidsAllowed, false);
  assert.equal(eventFeatures({ sourceInfo: [{ label: 'Things to know', value: 'Smoking not allowed at venue' }] }).smokingZone, false);
});

test('download includes every application-defined schema field and preserves long source details', () => {
  const full = 'A'.repeat(2100);
  const draft = toDraft({ ...event, sourceInfo: [{ label: 'FAQ', value: full }] }, 'https://example.com/e');
  const schema = eventModel(mongoose.createConnection()).schema;
  const fields = new Set(Object.keys(schema.paths).map(key => key.split('.')[0]));
  for (const field of ['_id', '__v', 'createdAt', 'updatedAt']) fields.delete(field);
  assert.deepEqual(Object.keys(draft).sort(), [...fields].sort());
  assert.equal(draft.venueId, null);
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.additionalInfo.filter(i => i.label === 'FAQ').map(i => i.value).join(''), full);
});

test('payload matches the required Venue reference and uses only fields in the Event schema', async () => {
  const payload = toPayload({ ...event, image_url: 'https://example.com/banner.jpg' }, 'https://example.com/e', { venueId });
  const Event = eventModel(mongoose.createConnection());
  const doc = new Event(payload);
  await doc.validate();
  assert.equal(doc.status, 'DRAFT');
  assert.equal(String(doc.venueId), venueId);
  for (const field of Object.keys(payload)) assert.ok(['real', 'nested'].includes(Event.schema.pathType(field)), `Unexpected field: ${field}`);
  assert.equal(payload.additionalInfo.find(info => info.label === 'Ticket types').value, 'General: INR 3999');
  assert.equal(payload.additionalInfo.find(info => info.label === 'Source image').value, 'https://example.com/banner.jpg');
  assert.equal(payload.slug, 'home-festival-2026-goa-2026-12-29');
  assert.ok(payload.ageLimit.length <= 30);
  assert.equal(payload.summary, 'Two days of music in Goa.'.length >= 40 ? payload.summary : 'Two days of music in Goa. Gates open at 2 PM.');
});

test('a missing or invalid venue cannot produce a create-event payload', async () => {
  assert.throws(() => toPayload(event, 'https://example.com/e'), /existing venue/);
  assert.throws(() => toPayload(event, 'https://example.com/e', { venueId: 'Goa' }), /existing venue/);
  const Event = eventModel(mongoose.createConnection());
  const { venueId: omitted, ...payload } = toPayload(event, 'https://example.com/e', { venueId });
  await assert.rejects(new Event(payload).validate(), { message: /venueId.*required/ });
});
