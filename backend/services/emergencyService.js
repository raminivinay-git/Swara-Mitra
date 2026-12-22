'use strict';

const crypto = require('crypto');
const { readStore, writeStore, listContacts } = require('./contactService');
const { validateLocationPayload } = require('./locationService');
const { sendEmergencySms } = require('./smsService');
const { initiateEmergencyCall } = require('./voiceService');

function generateEventId() {
  return `EMG-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Triggers a full emergency event with duplicate protection, GPS validation,
 * automated SMS dispatch to all contacts, and outbound voice call initiation.
 */
async function triggerEmergency({
  clientEventId = null,
  userName = '',
  location = null,
  contactsOverride = null,
  testMode = false,
  simulateScenario = 'normal'
}) {
  const store = readStore();

  // Duplicate-alert protection via clientEventId idempotency key
  if (clientEventId) {
    const existing = Object.values(store.emergencies).find((e) => e.clientEventId === clientEventId);
    if (existing) {
      return {
        duplicate: true,
        event: existing,
        statusCode: 200
      };
    }
  }

  const contacts = Array.isArray(contactsOverride) && contactsOverride.length > 0
    ? contactsOverride
    : listContacts();

  if (contacts.length === 0) {
    return {
      error: 'No emergency contacts configured. Add at least one valid +91 contact first.',
      statusCode: 400
    };
  }

  const eventId = generateEventId();
  const timestamp = new Date().toISOString();
  const validatedLocation = validateLocationPayload(location);

  const event = {
    eventId,
    clientEventId: clientEventId || null,
    userName: typeof userName === 'string' ? userName.trim().slice(0, 80) : '',
    active: true,
    testMode: Boolean(testMode),
    createdAt: timestamp,
    updatedAt: timestamp,
    location: validatedLocation,
    locationHistory: validatedLocation.available ? [validatedLocation] : [],
    dispatchedSmsContactIds: [],
    dispatchedCallContactIds: [],
    smsResults: [],
    callResults: [],
    summary: {
      locationStatus: validatedLocation.available ? 'acquired' : 'unavailable',
      smsStatus: 'pending',
      callStatus: 'pending'
    }
  };

  // 1. Send emergency SMS to all configured contacts (deduplicated per contact)
  for (const contact of contacts) {
    const cid = contact.id || contact.phone;
    if (event.dispatchedSmsContactIds.includes(cid)) continue;
    event.dispatchedSmsContactIds.push(cid);
    const res = await sendEmergencySms({
      contact,
      userName: event.userName,
      eventId,
      timestamp,
      location: validatedLocation,
      testMode,
      simulateScenario
    });
    event.smsResults.push(res);
  }
  const anySmsOk = event.smsResults.some((r) => r.ok);
  event.summary.smsStatus = anySmsOk ? 'accepted' : 'failed';

  // 2. Initiate automated voice calls (deduplicated per contact)
  for (const contact of contacts) {
    const cid = contact.id || contact.phone;
    if (event.dispatchedCallContactIds.includes(cid)) continue;
    event.dispatchedCallContactIds.push(cid);
    const res = await initiateEmergencyCall({
      contact,
      eventId,
      testMode,
      simulateScenario
    });
    event.callResults.push(res);
  }
  const anyCallOk = event.callResults.some((r) => r.ok);
  event.summary.callStatus = anyCallOk ? 'initiated' : 'failed';

  event.updatedAt = new Date().toISOString();
  store.emergencies[eventId] = event;
  writeStore(store);

  return { duplicate: false, event, statusCode: 201 };
}

async function sendEventSms(eventId, { testMode = false, simulateScenario = 'normal', retryFailedOnly = true } = {}) {
  const store = readStore();
  const event = store.emergencies[eventId];
  if (!event) return { error: 'Emergency event not found.', statusCode: 404 };

  const contacts = listContacts();
  const targets = retryFailedOnly
    ? contacts.filter((c) => {
        const prev = event.smsResults.find((r) => r.contactId === c.id);
        return !prev || !prev.ok;
      })
    : contacts.filter((c) => !event.dispatchedSmsContactIds.includes(c.id));

  if (targets.length === 0) {
    return { message: 'All contacts already received an accepted SMS for this event.', event, statusCode: 200 };
  }

  for (const contact of targets) {
    if (!event.dispatchedSmsContactIds.includes(contact.id)) {
      event.dispatchedSmsContactIds.push(contact.id);
    }
    const res = await sendEmergencySms({
      contact,
      userName: event.userName,
      eventId,
      timestamp: event.createdAt,
      location: event.location,
      testMode: testMode || event.testMode,
      simulateScenario
    });
    event.smsResults.push(res);
  }
  event.summary.smsStatus = event.smsResults.some((r) => r.ok) ? 'accepted' : 'failed';
  event.updatedAt = new Date().toISOString();
  writeStore(store);
  return { event, statusCode: 200 };
}

async function initiateEventCall(eventId, { testMode = false, simulateScenario = 'normal', contactId = null } = {}) {
  const store = readStore();
  const event = store.emergencies[eventId];
  if (!event) return { error: 'Emergency event not found.', statusCode: 404 };

  const contacts = listContacts();
  const targets = contactId
    ? contacts.filter((c) => c.id === contactId)
    : contacts.filter((c) => !event.dispatchedCallContactIds.includes(c.id));

  if (targets.length === 0) {
    return { message: 'Call already initiated for all contacts in this event (duplicate call prevented).', event, statusCode: 200 };
  }

  for (const contact of targets) {
    if (event.dispatchedCallContactIds.includes(contact.id)) continue;
    event.dispatchedCallContactIds.push(contact.id);
    const res = await initiateEmergencyCall({
      contact,
      eventId,
      testMode: testMode || event.testMode,
      simulateScenario
    });
    event.callResults.push(res);
  }
  event.summary.callStatus = event.callResults.some((r) => r.ok) ? 'initiated' : 'failed';
  event.updatedAt = new Date().toISOString();
  writeStore(store);
  return { event, statusCode: 200 };
}

function updateEmergencyLocation(eventId, locationPayload) {
  const store = readStore();
  const event = store.emergencies[eventId];
  if (!event) return { error: 'Emergency event not found.', statusCode: 404 };
  if (!event.active) {
    return { error: 'Emergency session has ended. Live location updates are stopped.', statusCode: 409 };
  }

  const validated = validateLocationPayload(locationPayload);
  if (!validated.available) {
    return { error: validated.reason, location: validated, statusCode: 400 };
  }

  event.location = validated;
  event.locationHistory.push(validated);
  if (event.locationHistory.length > 50) event.locationHistory.shift();
  event.summary.locationStatus = 'acquired';
  event.updatedAt = new Date().toISOString();
  writeStore(store);
  return { event, statusCode: 200 };
}

function endEmergencySession(eventId) {
  const store = readStore();
  const event = store.emergencies[eventId];
  if (!event) return { error: 'Emergency event not found.', statusCode: 404 };
  event.active = false;
  event.endedAt = new Date().toISOString();
  event.updatedAt = event.endedAt;
  writeStore(store);
  return { event, statusCode: 200 };
}

function getEmergencyEvent(eventId) {
  const store = readStore();
  const event = store.emergencies[eventId];
  if (!event) return { error: 'Emergency event not found.', statusCode: 404 };
  return { event, statusCode: 200 };
}

function recordVoiceWebhookStatus({ callSid, status, customField }) {
  const store = readStore();
  const normalized = String(status || '').toLowerCase();
  const validStatuses = ['completed', 'busy', 'no-answer', 'failed', 'in-progress', 'ringing'];
  const mappedStatus = validStatuses.includes(normalized) ? normalized : 'unknown';

  const event = customField && store.emergencies[customField]
    ? store.emergencies[customField]
    : Object.values(store.emergencies).find((e) =>
        e.callResults.some((c) => c.callSid === callSid)
      );

  if (!event) return { updated: false };
  const call = event.callResults.find((c) => c.callSid === callSid);
  if (call) {
    call.status = mappedStatus;
    call.statusUpdatedAt = new Date().toISOString();
    event.updatedAt = new Date().toISOString();
    writeStore(store);
    return { updated: true, eventId: event.eventId, callSid, status: mappedStatus };
  }
  return { updated: false };
}

module.exports = {
  triggerEmergency,
  sendEventSms,
  initiateEventCall,
  updateEmergencyLocation,
  endEmergencySession,
  getEmergencyEvent,
  recordVoiceWebhookStatus
};
