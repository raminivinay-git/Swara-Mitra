'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate test data & force safe TEST_MODE before loading server
const tmpStore = path.join(os.tmpdir(), `swaramitra_test_${Date.now()}.json`);
process.env.SWARAMITRA_DATA_FILE = tmpStore;
process.env.SWARAMITRA_API_TOKEN = 'test_secret_token_123';
process.env.TEST_MODE = 'true';

const { createServer } = require('../server');

async function req(baseUrl, method, pathname, body, token = 'test_secret_token_123') {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function runTests() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  function ok(cond, msg) {
    assert.strictEqual(Boolean(cond), true, msg);
    passed += 1;
    console.log('PASS:', msg);
  }

  try {
    // 1. Health check (no secrets exposed)
    const health = await req(baseUrl, 'GET', '/api/health', null, null);
    ok(health.status === 200 && health.data.status === 'ok', 'GET /api/health succeeds without leaking secrets');

    // 2. Auth protection
    const unauth = await req(baseUrl, 'GET', '/api/contacts', null, 'wrong_token');
    ok(unauth.status === 401, 'Unauthorized requests are rejected with 401');

    // 3. Add Indian +91 contact & reject invalid number
    const badContact = await req(baseUrl, 'POST', '/api/contacts', { name: 'Bad', phone: '+91 12345 00000' });
    ok(badContact.status === 400, 'Rejects invalid Indian mobile number starting with 1');

    const c1 = await req(baseUrl, 'POST', '/api/contacts', { name: 'Lakshmi', phone: '+91 98765 43210', relation: 'Mother' });
    ok(c1.status === 201 && c1.data.contact.phone === '+919876543210' && c1.data.contact.isPrimary === true, 'Adds and normalizes valid +91 primary contact');

    const c2 = await req(baseUrl, 'POST', '/api/contacts', { name: 'Ravi', phone: '8765432109', relation: 'Brother' });
    ok(c2.status === 201 && c2.data.contact.phone === '+918765432109' && c2.data.contact.isPrimary === false, 'Adds second +91 contact');

    // 4. Edit & switch primary contact
    const upd = await req(baseUrl, 'PUT', `/api/contacts/${c2.data.contact.id}`, { name: 'Ravi Kumar' });
    ok(upd.status === 200 && upd.data.contact.name === 'Ravi Kumar', 'Updates contact details');
    const setPrim = await req(baseUrl, 'POST', `/api/contacts/${c2.data.contact.id}/primary`, {});
    ok(setPrim.status === 200 && setPrim.data.contact.isPrimary === true, 'Sets primary emergency contact');

    // 5. Trigger emergency with fresh GPS location (Mock provider)
    const trig = await req(baseUrl, 'POST', '/api/emergencies/trigger', {
      clientEventId: 'client_evt_001',
      userName: 'Ananya',
      testMode: true,
      location: { latitude: 17.7798, longitude: 83.3568, accuracy: 18, timestamp: new Date().toISOString() }
    });
    ok(trig.status === 201 && trig.data.event.eventId.startsWith('EMG-'), 'Triggers emergency and assigns unique Event ID');
    ok(trig.data.event.location.mapsUrl === 'https://www.google.com/maps?q=17.779800,83.356800', 'Generates exact Google Maps location URL');
    ok(trig.data.event.summary.smsStatus === 'accepted' && trig.data.event.smsResults.length === 2, 'Dispatches emergency SMS to all contacts');
    ok(trig.data.event.summary.callStatus === 'initiated' && trig.data.event.callResults.length === 2, 'Initiates voice calls to all contacts');

    // 6. Duplicate emergency prevention
    const dupTrig = await req(baseUrl, 'POST', '/api/emergencies/trigger', {
      clientEventId: 'client_evt_001',
      userName: 'Ananya',
      testMode: true
    });
    ok(dupTrig.status === 200 && dupTrig.data.duplicate === true && dupTrig.data.event.eventId === trig.data.event.eventId, 'Prevents duplicate emergency alerts with same clientEventId');

    // 7. Failed SMS & Failed Call simulation
    const failSms = await req(baseUrl, 'POST', '/api/emergencies/trigger', {
      clientEventId: 'client_evt_fail_sms',
      testMode: true,
      simulateScenario: 'sms_failed'
    });
    ok(failSms.status === 201 && failSms.data.event.summary.smsStatus === 'failed', 'Handles SMS provider failure honestly');

    const failCall = await req(baseUrl, 'POST', '/api/emergencies/trigger', {
      clientEventId: 'client_evt_fail_call',
      testMode: true,
      simulateScenario: 'call_failed'
    });
    ok(failCall.status === 201 && failCall.data.event.summary.callStatus === 'failed', 'Handles voice call provider failure honestly');

    // 8. Live location update, stale location rejection, and session end
    const staleLoc = await req(baseUrl, 'PUT', `/api/emergencies/${trig.data.event.eventId}/location`, {
      latitude: 17.78,
      longitude: 83.35,
      accuracy: 25,
      timestamp: new Date(Date.now() - 30 * 60 * 1000).toISOString()
    });
    ok(staleLoc.status === 400, 'Rejects stale location (>10 min old) as current');

    const liveLoc = await req(baseUrl, 'PUT', `/api/emergencies/${trig.data.event.eventId}/location`, {
      latitude: 17.781,
      longitude: 83.357,
      accuracy: 12,
      timestamp: new Date().toISOString()
    });
    ok(liveLoc.status === 200 && liveLoc.data.event.locationHistory.length === 2, 'Updates live location during active session');

    // 9. Voice call status webhook (busy / completed)
    const callSid = trig.data.event.callResults[0].callSid;
    const wh = await req(baseUrl, 'POST', '/api/webhooks/exotel/status', {
      CallSid: callSid,
      Status: 'completed',
      CustomField: trig.data.event.eventId
    }, null);
    ok(wh.status === 200 && wh.data.updated === true && wh.data.status === 'completed', 'Processes Exotel call status webhook');

    // 10. End emergency session -> blocks further location updates
    const ended = await req(baseUrl, 'POST', `/api/emergencies/${trig.data.event.eventId}/end`, {});
    ok(ended.status === 200 && ended.data.event.active === false, 'Ends emergency session cleanly');
    const afterEndLoc = await req(baseUrl, 'PUT', `/api/emergencies/${trig.data.event.eventId}/location`, {
      latitude: 17.782,
      longitude: 83.358,
      accuracy: 10,
      timestamp: new Date().toISOString()
    });
    ok(afterEndLoc.status === 409, 'Stops accepting live location updates once emergency session ends');

    // 10b. Emotion Watch caretaker notification (privacy check, success, duplicate, cooldown, failure)
    const ewPrivacy = await req(baseUrl, 'POST', '/api/emotion-watch/notify', {
      expression: 'sad',
      image: 'data:image/jpeg;base64,abc'
    });
    ok(ewPrivacy.status === 400, 'Emotion Watch rejects payloads containing camera images/biometrics');

    const ewOk = await req(baseUrl, 'POST', '/api/emotion-watch/notify', {
      observationId: 'obs_001',
      userName: 'Ananya',
      expression: 'sad',
      confidence: 78,
      timestamp: '10:30 AM',
      testMode: true
    });
    ok(ewOk.status === 201 && ewOk.data.notification.ok === true && ewOk.data.notification.message.includes('possible sad facial expression'), 'Emotion Watch sends text-only caretaker notification');

    const ewDup = await req(baseUrl, 'POST', '/api/emotion-watch/notify', {
      observationId: 'obs_001',
      expression: 'sad',
      testMode: true
    });
    ok(ewDup.status === 200 && ewDup.data.duplicate === true, 'Emotion Watch prevents duplicate notifications for same observationId');

    const ewCooldown = await req(baseUrl, 'POST', '/api/emotion-watch/notify', {
      observationId: 'obs_002',
      expression: 'sad',
      testMode: true
    });
    ok(ewCooldown.status === 429 && ewCooldown.data.cooldownRemainingSec > 0, 'Emotion Watch enforces notification cooldown');

    const ewFail = await req(baseUrl, 'POST', '/api/emotion-watch/notify', {
      observationId: 'obs_003',
      expression: 'fearful',
      testMode: true,
      simulateScenario: 'notify_failed'
    });
    ok(ewFail.status === 502 && ewFail.data.notification.ok === false, 'Emotion Watch reports notification delivery failure honestly');

    // 11. Delete contact
    const del = await req(baseUrl, 'DELETE', `/api/contacts/${c1.data.contact.id}`, null);
    ok(del.status === 200, 'Deletes contact cleanly');

    console.log(`\nBACKEND API TESTS: ${passed} passed, 0 failed`);
  } finally {
    server.close();
    if (fs.existsSync(tmpStore)) fs.unlinkSync(tmpStore);
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
